import { useId, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { cn } from "@/lib/utils";
import { HelpTip } from "../ui/help-tip";

/** Wires a row's label, description, help and error to its control. */
export interface SettingsFieldProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

const controlWidths = {
  fit: "shrink-0",
  field: "w-64 shrink-0 max-[620px]:w-full",
  wide: "w-96 shrink-0 max-[620px]:w-full",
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
    <div id={id} className="scroll-mt-8 grid min-w-0 gap-2 px-3.5 py-2.5">
      <div
        className={cn(
          "flex min-w-0 items-center justify-between gap-4",
          control !== "fit" &&
            !stacked &&
            "max-[620px]:flex-col max-[620px]:items-stretch max-[620px]:gap-2",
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
          {error && (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        {stacked ? action : field}
      </div>
      {stacked && field}
    </div>
  );
});
