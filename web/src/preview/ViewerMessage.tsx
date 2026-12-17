import type { ReactNode } from "react";
import { Icon } from "../theme/Icon";

/** A message in the viewer instead of the file: an icon, a title, a line of help and optional actions. */
export function ViewerMessage({ icon, title, body, children }: { icon: string; title: string; body: string; children?: ReactNode }) {
  return (
    <div className="viewer__message">
      <Icon name={icon} className="viewer__message-icon" />
      <p className="viewer__message-title">{title}</p>
      <p>{body}</p>
      {children}
    </div>
  );
}
