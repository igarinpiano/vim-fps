//! Self-update from GitHub Releases. The release workflow uploads
//! `vimfps-<version>-<target>.tar.gz` (or `.zip` on Windows), `SHA256SUMS`
//! and `vimfps-<version>.sigstore.json`, GitHub's signed statement of what it
//! built; this downloads the archive for the target the running binary was
//! built for, checks its SHA-256 and that statement (see provenance.rs), and
//! replaces the executable.

use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const REPO: &str = "igarinpiano/vim-fps";
pub const TARGET: &str = env!("VIMFPS_TARGET");
const BIN: &str = if cfg!(windows) {
    "vimfps.exe"
} else {
    "vimfps"
};

#[derive(clap::Args)]
pub struct UpdateArgs {
    /// 確認だけして更新しない
    #[arg(long)]
    pub check: bool,
    /// 確認なしで更新する
    #[arg(short, long)]
    pub yes: bool,
    /// この版にする (1.10.0 以降。例: 1.10.14。古い版にも戻せます)
    #[arg(long, value_name = "版", value_parser = wanted)]
    pub to: Option<String>,
}

/// The oldest version `--to` goes to.
const OLDEST: (u64, u64, u64) = (1, 10, 0);
/// Since this one there is `--to`.
const TO_SINCE: (u64, u64, u64) = (1, 10, 14);

/// The version somebody asks for: three numbers, with or without a v.
fn wanted(v: &str) -> Result<String, String> {
    let v = v.trim();
    let plain = v.strip_prefix('v').unwrap_or(v);
    let whole = parse_version(plain).filter(|(a, b, c)| format!("{a}.{b}.{c}") == plain);
    match whole {
        None => Err("1.10.14 のように、3 つの数字で書いてください".into()),
        Some(n) if n < OLDEST => Err("選べるのは 1.10.0 以降です".into()),
        Some(_) => Ok(plain.into()),
    }
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
}

/// (major, minor, patch) of "v1.2.3" / "1.2.3"; pre-release suffixes ignored.
pub fn parse_version(v: &str) -> Option<(u64, u64, u64)> {
    let v = v.trim().trim_start_matches('v');
    let core = v.split(['-', '+']).next()?;
    let mut it = core.split('.').map(|x| x.parse::<u64>().ok());
    Some((it.next()??, it.next()??, it.next().flatten().unwrap_or(0)))
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

pub fn agent(timeout: u64) -> ureq::Agent {
    use ureq::tls::{PemItem, RootCerts, TlsConfig};
    // Built-in (webpki) roots, or the PEM bundle in SSL_CERT_FILE (for
    // networks behind an inspecting proxy).
    let mut tls = TlsConfig::builder();
    if let Some(path) = std::env::var_os("SSL_CERT_FILE")
        && let Ok(pem) = std::fs::read(path)
    {
        let certs: Vec<_> = ureq::tls::parse_pem(&pem)
            .filter_map(|i| match i {
                Ok(PemItem::Certificate(c)) => Some(c),
                _ => None,
            })
            .collect();
        if !certs.is_empty() {
            tls = tls.root_certs(RootCerts::new_with_certs(&certs));
        }
    }
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(timeout)))
        .tls_config(tls.build())
        .build()
        .into()
}

/// The newest release: as GitHub's API tells it, or, when that refuses (it
/// answers 60 times an hour for each address, which a shared one soon uses
/// up), as the page of the releases does.
fn latest_release(timeout: u64) -> Result<Release, String> {
    from_api(timeout).or_else(|e| from_page(timeout).map_err(|_| e))
}

/// The page of the newest release goes on to the one with its version.
fn from_page(timeout: u64) -> Result<Release, String> {
    use ureq::ResponseExt;
    let url = format!("https://github.com/{REPO}/releases/latest");
    let answer = agent(timeout)
        .get(&url)
        .header(
            "User-Agent",
            concat!("vimfps-updater/", env!("CARGO_PKG_VERSION")),
        )
        .call()
        .map_err(|e| e.to_string())?;
    release_at(&answer.get_uri().to_string()).ok_or_else(|| "リリースがありません".into())
}

/// The release of this version, if there is one.
fn release_of(version: &str) -> Result<Release, String> {
    let page = format!("https://github.com/{REPO}/releases/tag/v{version}");
    let rel = release_at(&page).ok_or("リリースがありません")?;
    let sums = format!("https://github.com/{REPO}/releases/download/v{version}/SHA256SUMS");
    // (A GET, as `download` does: where it leads to may refuse a HEAD.)
    match agent(15).get(&sums).call() {
        Ok(_) => Ok(rel),
        Err(ureq::Error::StatusCode(404)) => Err(format!(
            "v{version} は公開されていません (公開中の版: https://github.com/{REPO}/releases)"
        )),
        Err(e) => Err(format!("リリース情報を取得できません: {e}")),
    }
}

/// The release whose page this is, with the files `update` needs of it (their
/// names are always these).
fn release_at(page: &str) -> Option<Release> {
    let tag = page
        .strip_prefix(&format!("https://github.com/{REPO}/releases/tag/"))?
        .split(['/', '?', '#'])
        .next()?;
    parse_version(tag)?;
    let version = tag.trim_start_matches('v');
    let end = if cfg!(windows) { "zip" } else { "tar.gz" };
    let assets = [
        format!("vimfps-{version}-{TARGET}.{end}"),
        "SHA256SUMS".into(),
        format!("vimfps-{version}.sigstore.json"),
    ]
    .map(|name| Asset {
        browser_download_url: format!("https://github.com/{REPO}/releases/download/{tag}/{name}"),
        name,
    });
    Some(Release {
        tag_name: tag.into(),
        html_url: page.into(),
        assets: assets.into(),
    })
}

fn from_api(timeout: u64) -> Result<Release, String> {
    let url = format!("https://api.github.com/repos/{REPO}/releases/latest");
    agent(timeout)
        .get(&url)
        .header(
            "User-Agent",
            concat!("vimfps-updater/", env!("CARGO_PKG_VERSION")),
        )
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("リリース情報を取得できません: {e}"))?
        .body_mut()
        .read_json::<Release>()
        .map_err(|e| format!("リリース情報を読めません: {e}"))
}

fn download(url: &str) -> Result<Vec<u8>, String> {
    agent(300)
        .get(url)
        .header(
            "User-Agent",
            concat!("vimfps-updater/", env!("CARGO_PKG_VERSION")),
        )
        .call()
        .map_err(|e| format!("ダウンロードできません ({url}): {e}"))?
        .body_mut()
        .with_config()
        .limit(256 * 1024 * 1024)
        .read_to_vec()
        .map_err(|e| format!("ダウンロードに失敗しました: {e}"))
}

/// Printed by `vimfps host` at start-up (quietly does nothing on failure).
pub fn notify_if_newer() {
    if let Ok(r) = latest_release(4)
        && is_newer(&r.tag_name, env!("CARGO_PKG_VERSION"))
    {
        println!(
            "  新しいバージョン {} があります。`vimfps update` で更新できます",
            r.tag_name
        );
    }
}

pub fn run(args: &UpdateArgs) -> i32 {
    match update(args) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("error: {e}");
            1
        }
    }
}

fn update(args: &UpdateArgs) -> Result<(), String> {
    let current = env!("CARGO_PKG_VERSION");
    println!("現在のバージョン: v{current} ({TARGET})");
    let rel = if let Some(to) = &args.to {
        if to == current {
            println!("もう v{to} です");
            return Ok(());
        }
        let rel = release_of(to)?;
        println!("指定したバージョン: {} (公開されています)", rel.tag_name);
        rel
    } else {
        let rel = latest_release(15)?;
        println!("最新のバージョン: {}", rel.tag_name);
        if !is_newer(&rel.tag_name, current) {
            println!("最新です");
            return Ok(());
        }
        rel
    };
    if args.check {
        let to = args.to.as_ref().map(|v| format!(" --to {v}"));
        println!(
            "入れ替えるには `vimfps update{}` を実行してください ({})",
            to.unwrap_or_default(),
            rel.html_url
        );
        return Ok(());
    }
    let version = rel.tag_name.trim_start_matches('v');
    let stem = format!("vimfps-{version}-{TARGET}");
    let asset = rel
        .assets
        .iter()
        .find(|a| a.name == format!("{stem}.tar.gz") || a.name == format!("{stem}.zip"))
        .ok_or_else(|| {
            format!(
                "このプラットフォーム ({TARGET}) 向けのファイルがリリースにありません: {}",
                rel.html_url
            )
        })?;
    if !args.yes
        && !confirm(&format!(
            "v{current} → {} に{}しますか? [y/N] ",
            rel.tag_name,
            if args.to.is_some() {
                "変更"
            } else {
                "更新"
            }
        ))
    {
        println!("中止しました");
        return Ok(());
    }
    println!("ダウンロード中: {}", asset.name);
    let archive = download(&asset.browser_download_url)?;

    let sums = rel
        .assets
        .iter()
        .find(|a| a.name == "SHA256SUMS")
        .ok_or("リリースに SHA256SUMS がありません")?;
    let sums = String::from_utf8(download(&sums.browser_download_url)?)
        .map_err(|_| "SHA256SUMS が読めません")?;
    let want = expected_sum(&sums, &asset.name).ok_or("SHA256SUMS にこのファイルがありません")?;
    let got = hex(&Sha256::digest(&archive));
    if !want.eq_ignore_ascii_case(&got) {
        return Err(format!("SHA-256 が一致しません (期待 {want}, 実際 {got})"));
    }
    println!("SHA-256 を確認しました");
    let signed = rel
        .assets
        .iter()
        .find(|a| a.name == format!("vimfps-{version}.sigstore.json"));
    built_by_us(&asset.name, &got, signed).map_err(|e| {
        format!(
            "ダウンロードしたファイルが、vim-fps の公開の仕組みで作られたものか確かめられません: {e}\n更新を中止しました (いまの版はそのままです)。時間をおいて、もう一度試してください: {}",
            rel.html_url
        )
    })?;
    println!("署名を確認しました (GitHub Actions で {REPO} から作られたもの)");

    let bin = if asset.name.ends_with(".zip") {
        extract_zip(&archive)?
    } else {
        extract_tar_gz(&archive)?
    };
    let tmp = own_file(&bin).map_err(|e| format!("一時ファイルを作れません: {e}"))?;
    let r = self_replace::self_replace(&tmp)
        .map_err(|e| format!("実行ファイルを置き換えられません: {e}"));
    let _ = std::fs::remove_file(&tmp);
    r?;
    println!("{} になりました", rel.tag_name);
    if parse_version(version).is_some_and(|v| v < TO_SINCE) {
        println!(
            "この版の update では版を選べません。`vimfps update` で、そのときの最新版に戻ります"
        );
    }
    Ok(())
}

/// Whether this very file was built by a workflow of this repository. The
/// statement lies with the release; if not, GitHub has it, too.
fn built_by_us(name: &str, sha256: &str, signed: Option<&Asset>) -> Result<(), String> {
    let mut why = "署名がありません".to_string();
    let mut check = |bundle: &Value| match crate::provenance::verify(bundle, REPO, name, sha256) {
        Ok(()) => true,
        Err(e) => {
            why = e;
            false
        }
    };
    if let Some(a) = signed
        && let Ok(data) = download(&a.browser_download_url)
        && bundles(&data).iter().any(&mut check)
    {
        return Ok(());
    }
    let url = format!("https://api.github.com/repos/{REPO}/attestations/sha256:{sha256}");
    let list = download(&url).map(|d| serde_json::from_slice::<Value>(&d).unwrap_or_default());
    let list = list.unwrap_or_default();
    let all = list["attestations"].as_array().map_or(&[][..], |l| l);
    if all.iter().any(|a| check(&a["bundle"])) {
        return Ok(());
    }
    Err(why)
}

/// The bundles in a file: one, or one in each line.
fn bundles(data: &[u8]) -> Vec<Value> {
    if let Ok(one) = serde_json::from_slice(data) {
        return vec![one];
    }
    let line = |l: &[u8]| serde_json::from_slice(l).ok();
    data.split(|b| *b == b'\n').filter_map(line).collect()
}

/// A program of our own in the folder for temporary files, where others may
/// write, too: under a name that cannot be guessed.
fn own_file(program: &[u8]) -> std::io::Result<PathBuf> {
    let name = format!("vimfps-update-{}", crate::admin::new_key());
    let path = std::env::temp_dir().join(name);
    new_file(&path, program)?;
    Ok(path)
}

/// A file that was not there before (nothing laid there beforehand is followed
/// or written to), and that nobody else may change.
fn new_file(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut how = std::fs::OpenOptions::new();
    how.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut how, 0o700);
    let mut f = how.open(path)?;
    f.write_all(data).inspect_err(|_| {
        let _ = std::fs::remove_file(path);
    })
}

pub fn confirm(prompt: &str) -> bool {
    print!("{prompt}");
    let _ = std::io::stdout().flush();
    let mut s = String::new();
    std::io::stdin().read_line(&mut s).is_ok() && matches!(s.trim(), "y" | "Y" | "yes")
}

pub fn expected_sum(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|l| {
        let mut it = l.split_whitespace();
        let sum = it.next()?;
        let file = it.next()?.trim_start_matches('*');
        (file == name).then(|| sum.to_string())
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn extract_tar_gz(data: &[u8]) -> Result<Vec<u8>, String> {
    let gz = flate2::read::GzDecoder::new(data);
    let mut ar = tar::Archive::new(gz);
    for entry in ar.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path().map_err(|e| e.to_string())?.into_owned();
        if path.file_name().and_then(|n| n.to_str()) == Some(BIN) {
            let mut v = Vec::new();
            entry.read_to_end(&mut v).map_err(|e| e.to_string())?;
            return Ok(v);
        }
    }
    Err(format!("アーカイブに {BIN} がありません"))
}

fn extract_zip(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(data)).map_err(|e| e.to_string())?;
    for i in 0..z.len() {
        let mut f = z.by_index(i).map_err(|e| e.to_string())?;
        // Only a regular file named like the binary (any folder) is taken.
        let full = f.name().map_err(|e| e.to_string())?.into_owned();
        let name = full.rsplit(['/', '\\']).next().unwrap_or("");
        if f.is_file() && name == BIN {
            let mut v = Vec::new();
            f.read_to_end(&mut v).map_err(|e| e.to_string())?;
            return Ok(v);
        }
    }
    Err(format!("アーカイブに {BIN} がありません"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(is_newer("v1.0.1", "1.0.0"));
        assert!(is_newer("v2.0.0", "1.9.9"));
        assert!(is_newer("v1.10.0", "1.9.0"));
        assert!(!is_newer("v1.0.0", "1.0.0"));
        assert!(!is_newer("v0.9.0", "1.0.0"));
        assert!(!is_newer("garbage", "1.0.0"));
        assert_eq!(parse_version("v1.2.3-rc.1"), Some((1, 2, 3)));
    }

    #[test]
    fn a_version_to_go_to() {
        for (said, is) in [
            ("1.10.0", "1.10.0"),
            ("v1.10.13", "1.10.13"),
            (" 1.11.0 ", "1.11.0"),
            ("2.0.0", "2.0.0"),
        ] {
            assert_eq!(wanted(said).as_deref(), Ok(is));
        }
        for old in ["1.9.0", "v1.0.0", "0.10.0"] {
            assert!(wanted(old).unwrap_err().contains("1.10.0 以降"), "{old}");
        }
        // (It becomes part of an address.)
        for no in [
            "",
            "1.10",
            "1.10.x",
            "latest",
            "1.10.13-rc1",
            "1.10.013",
            "1.10.13/..",
            "1.10.13.1",
            "vv1.10.13",
            "1.10.13?a",
            "+1.10.13",
        ] {
            assert!(wanted(no).unwrap_err().contains("3 つの数字"), "{no}");
        }
        let current = parse_version(env!("CARGO_PKG_VERSION")).unwrap();
        assert!(current >= TO_SINCE);
    }

    #[test]
    fn a_release_without_the_api() {
        let site = format!("https://github.com/{REPO}/releases");
        let r = release_at(&format!("{site}/tag/v1.10.9")).unwrap();
        assert_eq!(r.tag_name, "v1.10.9");
        let names: Vec<&str> = r.assets.iter().map(|a| a.name.as_str()).collect();
        assert!(names[0].starts_with(&format!("vimfps-1.10.9-{TARGET}.")));
        assert_eq!(names[1..], ["SHA256SUMS", "vimfps-1.10.9.sigstore.json"]);
        for a in &r.assets {
            let url = format!("{site}/download/v1.10.9/{}", a.name);
            assert_eq!(a.browser_download_url, url);
        }
        // Somewhere else, or no version: not a release.
        for page in [
            format!("{site}/latest"),
            site.clone(),
            format!("{site}/tag/nightly"),
            "https://example.com/releases/tag/v9.9.9".into(),
            format!("https://github.com/other/{REPO}/releases/tag/v9.9.9"),
        ] {
            assert!(release_at(&page).is_none(), "{page}");
        }
    }

    #[test]
    fn a_file_of_our_own() {
        let (a, b) = (own_file(b"one").unwrap(), own_file(b"two").unwrap());
        assert_ne!(a, b);
        assert_eq!(std::fs::read(&a).unwrap(), b"one");
        assert!(
            !a.to_string_lossy()
                .contains(&format!("-{}", std::process::id()))
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&a).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "{mode:o}");
        }
        // What is there already is left alone; so is what a link leads to.
        let mut taken = vec![a.clone()];
        #[cfg(unix)]
        {
            let link = a.with_extension("link");
            std::os::unix::fs::symlink(&b, &link).unwrap();
            taken.push(link);
        }
        for path in &taken {
            let e = new_file(path, b"three").unwrap_err();
            assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
        }
        assert_eq!(std::fs::read(&a).unwrap(), b"one");
        assert_eq!(std::fs::read(&b).unwrap(), b"two");
        for f in taken.into_iter().chain([b]) {
            std::fs::remove_file(f).unwrap();
        }
    }

    #[test]
    fn one_bundle_or_many() {
        let n = |s: &str| bundles(s.as_bytes()).len();
        assert_eq!(n("{\"a\": 1}\n"), 1);
        assert_eq!(n("{\n  \"a\": 1\n}\n"), 1);
        assert_eq!(n("{\"a\":1}\n{\"a\":2}\n"), 2);
        assert_eq!(n("<html>"), 0);
    }

    #[test]
    fn sums() {
        let s = "abc123  vimfps-1.0.0-x86_64-unknown-linux-gnu.tar.gz\ndef456  vimfps-1.0.0-x86_64-pc-windows-msvc.zip\n";
        assert_eq!(
            expected_sum(s, "vimfps-1.0.0-x86_64-pc-windows-msvc.zip").as_deref(),
            Some("def456")
        );
        assert_eq!(expected_sum(s, "nope"), None);
    }

    #[test]
    fn zip_round_trip() {
        use zip::write::SimpleFileOptions;
        let body = b"MZ fake exe";
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        w.add_directory("vimfps-1.0.0-x/", SimpleFileOptions::default())
            .unwrap();
        w.start_file(
            format!("vimfps-1.0.0-x/{BIN}"),
            SimpleFileOptions::default(),
        )
        .unwrap();
        w.write_all(body).unwrap();
        w.start_file("vimfps-1.0.0-x/README.md", SimpleFileOptions::default())
            .unwrap();
        w.write_all(b"readme").unwrap();
        let data = w.finish().unwrap().into_inner();
        assert_eq!(extract_zip(&data).unwrap(), body);
        assert!(extract_zip(b"not a zip").is_err());
    }

    #[test]
    fn tar_round_trip() {
        let mut builder = tar::Builder::new(Vec::new());
        let body = b"#!/bin/sh\necho hi\n";
        let mut h = tar::Header::new_gnu();
        h.set_size(body.len() as u64);
        h.set_mode(0o755);
        h.set_cksum();
        builder
            .append_data(&mut h, format!("vimfps-1.0.0-x/{BIN}"), &body[..])
            .unwrap();
        let tar = builder.into_inner().unwrap();
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(&tar).unwrap();
        let data = gz.finish().unwrap();
        assert_eq!(extract_tar_gz(&data).unwrap(), body);
    }
}
