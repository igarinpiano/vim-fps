// Places in a ranking. Those who are level share one: 1, 1, 3.
//
// Pure module: no DOM, testable with node --test.

/// Whether two players are level. With respawns: as many kills and as many
/// deaths. Without, only those still standing can be, by their kills (of
/// those who fell, whoever fell later is ahead).
function level(a, b, respawn) {
  if (a.kills !== b.kills) return false;
  return respawn ? a.deaths === b.deaths : !a.out && !b.out;
}

/// `rows`: the best first, as the server sends them. Returns what goes with
/// each: { place, shared: whether someone else has the same one }.
export function places(rows, respawn = true) {
  const out = rows.map((_, i) => ({ place: i + 1, shared: false }));
  for (let i = 1; i < rows.length; i++) {
    if (!level(rows[i - 1], rows[i], respawn)) continue;
    out[i].place = out[i - 1].place;
    out[i].shared = out[i - 1].shared = true;
  }
  return out;
}

/// "1 位", or for a place that is shared "1 位タイ".
export function placeText({ place, shared }) {
  return `${place} 位${shared ? 'タイ' : ''}`;
}
