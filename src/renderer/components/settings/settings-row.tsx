import { useId, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { cn } from "@/lib/utils";
import { HelpTip } from "../ui/help-tip";
import { SettingsChangeMark } from "./settings-change-mark";

/** Wires a row's label, description, help and error to its control. */
interface SettingsFieldProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

const controlWidths = {
  fit: "shrink-0",
  field: "w-full @min-[36rem]:w-64 @min-[36rem]:shrink-0",
  wide: "w-full @min-[36rem]:w-96 @min-[36rem]:shrink-0",
  /** The control sits below the label at full width. */
  stacked: "w-full",
} as const;

type FieldRender = (field: SettingsFieldProps) => ReactNode;
const isFieldRender = (children: ReactNode | FieldRender): children is FieldRender =>
  typeof children === "function";
const isPlainText = (label: ReactNode): label is string => typeof label === "string";

/**
 * One setting inside a SettingsGroup. Pass a function when the row has one main
 * control, and spread its argument on that control. The row observes so store
 * reads inside that function stay reactive.
 */
export const SettingsRow = observer(function SettingsRow({
  id,
  controlId,
  label,
  description,
  help,
  error,
  note,
  action,
  control = "field",
  children,
}: {
  id?: string;
  controlId?: string;
  label: ReactNode;
  description?: ReactNode;
  /** Secondary explanation behind an info button. Never a warning. */
  help?: string;
  error?: ReactNode;
  /** An action about the setting itself, below its description. */
  note?: ReactNode;
  /** Trailing action beside the label of a stacked control. */
  action?: ReactNode;
  control?: keyof typeof controlWidths;
  children?: ReactNode | FieldRender;
}) {
  const generatedId = useId();
  const fieldId = controlId ?? generatedId;
  const descriptionId = `${fieldId}-description`;
  const helpId = `${fieldId}-help`;
  const errorId = `${fieldId}-error`;
  const describedBy = [description && descriptionId, help && helpId, error && errorId]
    .filter(Boolean)
    .join(" ");
  const stacked = control === "stacked";
  const labelClassName = "text-xs font-medium text-foreground";
  const field = children && (
    <div className={cn("flex min-w-0 items-center justify-end gap-1.5", controlWidths[control])}>
      {isFieldRender(children)
        ? children({
            id: fieldId,
            ...(describedBy && { "aria-describedby": describedBy }),
            ...(error && { "aria-invalid": true }),
          })
        : children}
    </div>
  );
  return (
    <div id={id} className="@container min-w-0 scroll-mt-8 px-3.5 py-2.5">
      <div
        className={cn(
          "flex min-w-0",
          control === "fit" || stacked
            ? "items-center justify-between gap-4"
            : "flex-col gap-2 @min-[36rem]:flex-row @min-[36rem]:items-center @min-[36rem]:justify-between @min-[36rem]:gap-4",
        )}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1">
            {isFieldRender(children) ? (
              <label htmlFor={fieldId} className={labelClassName}>
                {label}
              </label>
            ) : (
              <strong className={labelClassName}>{label}</strong>
            )}
            {help && (
              <HelpTip
                id={helpId}
                subject={isPlainText(label) ? label : "this setting"}
                text={help}
              />
            )}
          </div>
          {description && (
            <div
              id={descriptionId}
              className="text-xs leading-normal text-muted-foreground [overflow-wrap:anywhere]"
            >
              {description}
            </div>
          )}
          {note}
          {error && (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        {stacked ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <SettingsChangeMark targetId={id} />
            {action}
          </div>
        ) : (
          <>
            <SettingsChangeMark targetId={id} className="self-end @min-[36rem]:self-center" />
            {field}
          </>
        )}
      </div>
      {stacked && <div className="mt-2">{field}</div>}
    </div>
  );
});
