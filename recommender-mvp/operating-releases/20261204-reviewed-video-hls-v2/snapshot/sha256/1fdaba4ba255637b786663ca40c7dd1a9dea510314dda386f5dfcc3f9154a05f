// Shared by the manual picker and a future importer-populated draft.
export function setReferenceSelected(library, appid, selected) {
  const previous = library.get(appid);
  if (!selected) {
    if (previous?.selection_created) library.delete(appid);
    else if (previous) previous.selected = false;
    return;
  }
  if (!previous) {
    library.set(appid, { appid, owned: 'unknown', played: 'yes',
      source: { owned: { kind: 'self_report', user_modified: false }, played: { kind: 'self_report', user_modified: false } },
      selected: true, selection_created: true });
    return;
  }
  previous.selected = true;
  if (previous.played !== 'yes') {
    previous.played = 'yes';
    previous.source.played = { kind: 'self_report', user_modified: true };
  }
}

export function referenceInputFromDraft(library) {
  const rows = [...library.values()].sort((a, b) => a.appid - b.appid);
  return { version: 2, anchor_selection: 'enjoyed_played/1',
    library_snapshot: rows.map(({ selected, selection_created, ...record }) => structuredClone(record)),
    anchors: rows.filter(row => row.selected).map(row => row.appid) };
}
