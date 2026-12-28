//! Whether a file comes out of this project's own release workflow.
//!
//! SHA256SUMS lies next to the files of a release: whoever can change the
//! files can change that, too. But when a release is made, GitHub also signs a
//! statement of which files (by their SHA-256) were built by which workflow of
//! which repository: SLSA provenance, in a Sigstore bundle. Its key is made
//! for that one run, and the certificate for it, good for ten minutes, names
//! the workflow; Sigstore's authority gives one with that name to nobody else.
//!
//! So this is looked at: the certificate comes from that authority and is for
//! signing code; it names a workflow of this repository, on a branch or a tag
//! of it (not a pull request); the statement bears a signature of its key; and
//! the statement names this very file. Not looked at is the entry in
//! Sigstore's public log, which tells when it was signed: by then the key is
//! gone for good.

use crate::ai::mcp::unbase64;
use rustls_pki_types::{CertificateDer, UnixTime};
use serde_json::Value;
use std::time::Duration;
use webpki::ring::{ECDSA_P256_SHA256, ECDSA_P384_SHA384};
use webpki::{EndEntityCert, KeyUsage, anchor_from_trusted_cert};

/// Sigstore's public authority (fulcio.sigstore.dev), good until October 2031:
/// "O=sigstore.dev, CN=sigstore" and "CN=sigstore-intermediate". SHA-256
/// 3ba7b6cc...a54680c1 and 15d79534...087efe47, as in Sigstore's trusted_root.json.
const ROOT: &[u8] = include_bytes!("sigstore/root.der");
const INTERMEDIATE: &[u8] = include_bytes!("sigstore/intermediate.der");

/// 1.3.6.1.5.5.7.3.3
const CODE_SIGNING: &[u8] = &[0x2b, 6, 1, 5, 5, 7, 3, 3];

const STATEMENT: &str = "application/vnd.in-toto+json";

/// Err: why this is no proof that a file of this name and SHA-256 was built by
/// a workflow of `repo`.
pub fn verify(bundle: &Value, repo: &str, name: &str, sha256: &str) -> Result<(), String> {
    let bytes = |v: &Value| v.as_str().and_then(unbase64);
    let made_of = &bundle["verificationMaterial"];
    let der = bytes(&made_of["certificate"]["rawBytes"])
        .or_else(|| bytes(&made_of["x509CertificateChain"]["certificates"][0]["rawBytes"]))
        .ok_or("証明書がありません")?;
    let der = CertificateDer::from(der);
    let cert = EndEntityCert::try_from(&der).map_err(|e| format!("証明書が読めません ({e})"))?;
    let root = CertificateDer::from(ROOT);
    let root = anchor_from_trusted_cert(&root).map_err(|e| e.to_string())?;
    // (It has long run out: what counts is that it was good when it was made.)
    let made = made_at(&der).ok_or("証明書の日付が読めません")?;
    cert.verify_for_usage(
        &[ECDSA_P384_SHA384, ECDSA_P256_SHA256],
        &[root],
        &[CertificateDer::from(INTERMEDIATE)],
        UnixTime::since_unix_epoch(Duration::from_secs(made)),
        KeyUsage::required(CODE_SIGNING),
        None,
        None,
    )
    .map_err(|e| format!("証明書の発行元が違います ({e})"))?;

    let ours = format!("https://github.com/{repo}/.github/workflows/");
    let by_us = |name: &str| {
        let on = name.strip_prefix(&ours).and_then(|n| n.split_once('@'));
        on.is_some_and(|(file, at)| {
            !file.contains('/') && (at.starts_with("refs/heads/") || at.starts_with("refs/tags/"))
        })
    };
    if !cert.valid_uri_names().any(by_us) {
        return Err("このプロジェクトの署名ではありません".into());
    }

    let said = &bundle["dsseEnvelope"];
    let kind = said["payloadType"].as_str().unwrap_or("");
    let body = bytes(&said["payload"]).ok_or("署名された内容がありません")?;
    let signature = bytes(&said["signatures"][0]["sig"]).ok_or("署名がありません")?;
    let mut signed = format!("DSSEv1 {} {kind} {} ", kind.len(), body.len()).into_bytes();
    signed.extend(&body);
    cert.verify_signature(ECDSA_P256_SHA256, &signed, &signature)
        .map_err(|_| "署名が内容と合いません")?;

    let says: Value = serde_json::from_slice(&body).map_err(|_| "署名された内容が読めません")?;
    let provenance = says["predicateType"]
        .as_str()
        .is_some_and(|t| t.starts_with("https://slsa.dev/provenance/"));
    if kind != STATEMENT || !provenance {
        return Err("署名された内容が、作られ方の証明ではありません".into());
    }
    let this = |s: &Value| {
        let sum = s["digest"]["sha256"].as_str().unwrap_or("");
        s["name"] == name && sum.eq_ignore_ascii_case(sha256)
    };
    if !says["subject"]
        .as_array()
        .is_some_and(|l| l.iter().any(this))
    {
        return Err(format!("{name} の署名ではありません"));
    }
    Ok(())
}

/// When a certificate begins to be good (seconds since 1970).
fn made_at(der: &[u8]) -> Option<u64> {
    let (_, cert, _) = part(der)?;
    let (_, mut rest, _) = part(cert)?;
    // [0] version, serial number, algorithm, issuer; then from when to when.
    for _ in 0..4 {
        rest = part(rest)?.2;
    }
    let (_, dates, _) = part(rest)?;
    let (tag, text, _) = part(dates)?;
    let text = std::str::from_utf8(text).ok()?;
    // UTCTime: 261227223107Z (until 2049; there is another kind for later).
    let digits = text
        .strip_suffix('Z')
        .filter(|t| tag == 0x17 && t.len() == 12 && t.bytes().all(|b| b.is_ascii_digit()))?;
    let two = |i: usize| digits[i * 2..i * 2 + 2].parse::<u64>().ok();
    let (y, m, d) = (2000 + two(0)?, two(1)?, two(2)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Days since 1970, of years that begin in March.
    let (y, m) = if m > 2 { (y, m - 3) } else { (y - 1, m + 9) };
    let days = y * 365 + y / 4 - y / 100 + y / 400 + (m * 153 + 2) / 5 + d - 1 - 719_468;
    Some(days * 86_400 + two(3)? * 3600 + two(4)? * 60 + two(5)?)
}

/// The first part of some DER: its tag, what is in it, and what comes after.
fn part(b: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (tag, b) = b.split_first()?;
    let (first, b) = b.split_first()?;
    let (len, b) = match first {
        0..=0x7f => (*first as usize, b),
        0x81..=0x83 => {
            let (l, b) = b.split_at_checked((first & 0x7f) as usize)?;
            (l.iter().fold(0, |n, x| n << 8 | *x as usize), b)
        }
        _ => return None,
    };
    let (inside, after) = b.split_at_checked(len)?;
    Some((*tag, inside, after))
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = crate::update::REPO;
    const FILE: &str = "vimfps-1.10.3-x86_64-unknown-linux-gnu.tar.gz";
    const SUM: &str = "afb75b4e0b6dbb240c664245217e545c6882e159f7a9622117dae9298b0c572d";

    /// What GitHub signed when 1.10.3 was released (without the log's entry).
    fn real() -> Value {
        serde_json::from_str(include_str!("sigstore/v1.10.3.json")).unwrap()
    }

    fn no(bundle: &Value, repo: &str, name: &str, sum: &str) -> String {
        verify(bundle, repo, name, sum).unwrap_err()
    }

    #[test]
    fn a_real_release() {
        assert_eq!(verify(&real(), REPO, FILE, SUM), Ok(()));
        assert_eq!(verify(&real(), REPO, FILE, &SUM.to_uppercase()), Ok(()));
        let sums = "eaf393da54410aa6f0d8a6269062a68e62f70df1091890badeccb3cc56171342";
        assert_eq!(verify(&real(), REPO, "SHA256SUMS", sums), Ok(()));
    }

    #[test]
    fn another_file_another_project() {
        let b = real();
        let other = SUM.replace('a', "b");
        assert!(no(&b, REPO, FILE, &other).contains("の署名ではありません"));
        // An older file under a newer name.
        let newer = FILE.replace("1.10.3", "1.11.0");
        assert!(no(&b, REPO, &newer, SUM).contains("の署名ではありません"));
        for repo in [
            "somebody/vim-fps",
            "igarinpiano/vim",
            "igarinpiano/vim-fps2",
        ] {
            assert!(
                no(&b, repo, FILE, SUM).contains("このプロジェクトの"),
                "{repo}"
            );
        }
    }

    #[test]
    fn nothing_in_it_can_be_changed() {
        use serde_json::json;
        let text = |v: &Value| String::from_utf8(unbase64(v.as_str().unwrap()).unwrap()).unwrap();
        let base64 = |b: &[u8]| json!(crate::ai::canvas::base64(b));
        // Another sum in the statement.
        let mut b = real();
        let other = SUM.replace('a', "b");
        let said = text(&b["dsseEnvelope"]["payload"]).replace(SUM, &other);
        b["dsseEnvelope"]["payload"] = base64(said.as_bytes());
        assert!(no(&b, REPO, FILE, &other).contains("署名が内容と合いません"));
        // Any byte of the certificate or of the signature.
        let cert = unbase64(
            real()["verificationMaterial"]["certificate"]["rawBytes"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        for i in (0..cert.len()).step_by(7) {
            let mut c = cert.clone();
            c[i] ^= 1;
            let mut b = real();
            b["verificationMaterial"]["certificate"]["rawBytes"] = base64(&c);
            assert!(verify(&b, REPO, FILE, SUM).is_err(), "byte {i}");
        }
        for (at, with) in [
            ("/dsseEnvelope/payloadType", json!("text/plain")),
            ("/dsseEnvelope/signatures/0/sig", json!("MEQCIA==")),
            ("/dsseEnvelope/signatures", json!([])),
            ("/verificationMaterial", json!({})),
            ("/dsseEnvelope", Value::Null),
        ] {
            let mut b = real();
            *b.pointer_mut(at).unwrap() = with;
            assert!(verify(&b, REPO, FILE, SUM).is_err(), "{at}");
        }
        assert!(verify(&Value::Null, REPO, FILE, SUM).is_err());
    }

    /// Everything as it should be, from an authority that only calls itself
    /// Sigstore's.
    #[test]
    fn a_forged_authority() {
        let b: Value = serde_json::from_str(include_str!("sigstore/forged.json")).unwrap();
        assert!(no(&b, REPO, FILE, SUM).contains("発行元が違います"));
    }

    #[test]
    fn dates() {
        let der = |v: &Value| {
            let c = &v["verificationMaterial"]["certificate"]["rawBytes"];
            unbase64(c.as_str().unwrap()).unwrap()
        };
        // 2026-12-27 22:31:07, and what openssl says of the others.
        assert_eq!(made_at(&der(&real())), Some(1_798_410_667));
        assert_eq!(made_at(ROOT), Some(1_633_615_019));
        assert_eq!(made_at(INTERMEDIATE), Some(1_649_880_375));
        assert_eq!(made_at(&ROOT[..90]), None);
        assert_eq!(made_at(&[]), None);
    }
}
