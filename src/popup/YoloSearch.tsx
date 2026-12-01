import { useEffect, useState } from "preact/hooks";
import { send } from "../shared/messages";
import { MAX_BATCH_APPLICATIONS, type YoloSearch } from "../shared/yolo";
import { NumberInput, TagInput, Toggle } from "../options/components/controls";

/** One line for the closed editor: where and what YOLO searches, and how many per batch. */
export function searchSummary(s: YoloSearch): string {
  const where = s.locations.length ? s.locations.join(", ") : "Anywhere";
  return [
    s.remoteOk ? `${where} + remote` : where,
    `${s.queries.length} search${s.queries.length === 1 ? "" : "es"}`,
    `${s.batchSize} per batch`,
  ].join(" · ");
}

/**
 * YOLO's search settings, changed before a run (US roles one day, Canadian the next). Saved as YOLO settings are, so
 * the next batch, scheduled or forced, uses them.
 */
export function YoloSearchEditor(props: { search: YoloSearch; onSaved: () => void }) {
  const [s, setS] = useState(props.search);
  const key = JSON.stringify(props.search);
  useEffect(() => setS(props.search), [key]);
  const set = async (patch: Partial<YoloSearch>) => {
    const next = { ...s, ...patch };
    setS(next);
    await send({ type: "YOLO_SET_SEARCH", search: next });
    props.onSaved();
  };
  return (
    <details class="yolo-search">
      <summary>Search: {searchSummary(s)}</summary>
      <TagInput
        label="Locations"
        help='Countries, regions or cities, e.g. "Canada", "United States", "Seattle". Empty: anywhere. Queued jobs outside them wait until you switch back; jobs you queued yourself still go.'
        value={s.locations}
        onChange={(locations) => void set({ locations })}
      />
      <Toggle label="Include remote jobs" checked={s.remoteOk} onChange={(remoteOk) => void set({ remoteOk })} />
      <TagInput
        label="Search queries"
        help='Job titles to look for, e.g. "software engineer intern".'
        value={s.queries}
        onChange={(queries) => void set({ queries })}
      />
      <NumberInput
        label="Applications per batch"
        value={s.batchSize}
        min={0}
        max={MAX_BATCH_APPLICATIONS}
        onChange={(batchSize) => void set({ batchSize })}
      />
    </details>
  );
}
