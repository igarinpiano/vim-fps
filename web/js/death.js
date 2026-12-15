/// Which death screen is up while you wait to respawn: the blue stop
/// screen with its countdown, then the boot screen for the last
/// BOOT_TIME seconds.

export const BOOT_TIME = 0.8;

/// 'bsod', 'boot' or null (no death screen), and the seconds left.
/// - alive, respawnMode, intermission: from the game state. Once the match
///   is over (intermission set) the results come first: no death screen,
///   even if the respawn was still counting (the server holds it until the
///   next match starts everyone again).
/// - serverLeft: the server's respawn countdown (0 until the first snapshot
///   after the kill says otherwise).
/// - since: seconds since the kill, total: the respawn time.
/// - booting: the boot screen is already up (it stays until the respawn).
export function deathScreen({ alive, respawnMode, intermission, serverLeft, since, total, booting }) {
  if (alive || !respawnMode || intermission != null) return { screen: null, left: 0 };
  const local = Math.max(0, total - since);
  const left = serverLeft > 0 ? serverLeft : local;
  if (booting || left <= BOOT_TIME) return { screen: 'boot', left };
  return { screen: 'bsod', left };
}
