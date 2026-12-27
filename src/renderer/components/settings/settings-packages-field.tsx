import { SettingsRow } from "./settings-row";
import { Schema } from "effect";
import { useEffect, useState } from "react";
import {
  piSettingsSchema,
  type PiSettings,
} from "../../../contracts/conversations/session-contract";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

export function SettingsPackagesField({
  id,
  value,
  onApply,
}: {
  id?: string;
  value: PiSettings["packages"];
  onApply(value: PiSettings["packages"]): void;
}) {
  const serialized = JSON.stringify(value, null, 2);
  const [draft, setDraft] = useState(serialized);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setDraft(serialized);
    setError(undefined);
  }, [serialized]);
  const apply = () => {
    try {
      onApply(Schema.decodeUnknownSync(piSettingsSchema.fields.packages)(JSON.parse(draft)));
      setError(undefined);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    }
  };
  return (
    <SettingsRow
      id={id}
      label="Packages"
      description="Pi package sources as JSON. Saving reloads open sessions."
      error={error}
      control="stacked"
      action={
        <Button variant="outline" size="sm" onClick={apply}>
          Apply
        </Button>
      }
    >
      {(field) => (
        <Textarea
          {...field}
          dictation={false}
          aria-label="Pi packages"
          className="min-h-20 w-full font-mono text-xs"
          value={draft}
          rows={4}
          onChange={(event) => setDraft(event.target.value)}
        />
      )}
    </SettingsRow>
  );
}
