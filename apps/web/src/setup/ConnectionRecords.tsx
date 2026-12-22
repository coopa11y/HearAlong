import { useId, type ReactNode } from "react";
import { useNarrowSettings } from "./useNarrowSettings.js";

type RecordRow = {
  id: string;
  title: string;
  description?: ReactNode;
  values: ReactNode[];
  actions?: ReactNode;
};

export function ConnectionRecords({
  label,
  firstColumn,
  fields,
  rows,
  actions,
  hideCaption,
  stackedHeading: Heading = "h4",
  wide,
}: {
  label: string;
  firstColumn: string;
  fields: string[];
  rows: RecordRow[];
  actions: boolean;
  hideCaption?: boolean;
  stackedHeading?: "h3" | "h4";
  wide?: boolean;
}) {
  const stacked = useNarrowSettings(wide);
  const id = useId();
  if (stacked)
    return (
      <ul className="connection-records" aria-label={label}>
        {rows.map(row => (
          <li key={row.id}>
            <Heading>{row.title}</Heading>
            {row.description ? <p className="connection-record-description">{row.description}</p> : null}
            <dl>
              {fields.map((field, index) => (
                <div key={field}>
                  <dt>{field}</dt>
                  <dd>{row.values[index]}</dd>
                </div>
              ))}
            </dl>
            {row.actions ? <div className="connection-actions">{row.actions}</div> : null}
          </li>
        ))}
      </ul>
    );
  return (
    <div className="settings-table-scroll">
      <table className="settings-table">
        <caption className={hideCaption ? "sr-only" : undefined}>{label}</caption>
        <thead>
          <tr>
            <th scope="col">{firstColumn}</th>
            {fields.map(field => (
              <th scope="col" key={field}>
                {field}
              </th>
            ))}
            {actions ? <th scope="col">Actions</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.id}>
              <th scope="row" aria-labelledby={row.description ? `${id}-${row.id}` : undefined}>
                {row.description ? (
                  <>
                    <span id={`${id}-${row.id}`}>{row.title}</span>
                    <p className="connection-record-description">{row.description}</p>
                  </>
                ) : (
                  row.title
                )}
              </th>
              {fields.map((field, index) => (
                <td key={field}>{row.values[index]}</td>
              ))}
              {actions ? (
                <td>
                  <div className="connection-actions">{row.actions}</div>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
