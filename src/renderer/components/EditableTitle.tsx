import type { KeyboardEvent } from 'react';

interface Props {
  value: string;
  editing: boolean;
  className?: string;
  onCommit(value: string): void;
  onCancel(): void;
}

/** A title that turns into a text box while `editing`. Enter/blur commits, Escape cancels. */
export function EditableTitle({ value, editing, className, onCommit, onCancel }: Props) {
  if (!editing) {
    return <span className={className}>{value}</span>;
  }
  return (
    <input
      className="title-input"
      autoFocus
      defaultValue={value}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onBlur={(e) => onCommit(e.currentTarget.value)}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          onCommit(e.currentTarget.value);
        } else if (e.key === 'Escape') {
          onCancel();
        }
      }}
    />
  );
}
