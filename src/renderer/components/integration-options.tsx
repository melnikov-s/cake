import type {
  ChatConfiguration,
  ModelOption,
} from "../../contracts/conversations/session-contract";
import { Input } from "./ui/input";
import { Select } from "./ui/select";

export function IntegrationOptions({
  fields,
  options,
  onChange,
}: {
  fields: ModelOption["options"];
  options: ChatConfiguration["options"];
  onChange(options: NonNullable<ChatConfiguration["options"]>): void;
}) {
  return fields?.map((field) => {
    const value = options?.[field.id];
    const update = (next: string) => {
      const updated = { ...options };
      if (next === "") delete updated[field.id];
      else if (field.type === "number") updated[field.id] = Number(next);
      else if (field.type === "boolean") updated[field.id] = next === "true";
      else updated[field.id] = next;
      onChange(updated);
    };
    const fallback = field.default == null ? "Default" : `Default (${field.default})`;
    return (
      <label key={field.id} className="flex items-center justify-between gap-3 text-xs">
        {field.label}
        {field.type === "boolean" || field.type === "select" ? (
          <Select
            className="max-w-40 text-xs"
            value={String(value ?? "")}
            onChange={(event) => update(event.target.value)}
          >
            <option value="">{fallback}</option>
            {field.type === "boolean" ? (
              <>
                <option value="true">On</option>
                <option value="false">Off</option>
              </>
            ) : (
              field.choices?.map((choice) => (
                <option key={choice} value={choice}>
                  {choice}
                </option>
              ))
            )}
          </Select>
        ) : (
          <Input
            className="max-w-40 text-xs"
            type={field.type === "number" ? "number" : field.secret ? "password" : "text"}
            step={field.type === "number" ? "any" : undefined}
            value={String(value ?? "")}
            placeholder={fallback}
            onChange={(event) => update(event.target.value)}
          />
        )}
      </label>
    );
  });
}
