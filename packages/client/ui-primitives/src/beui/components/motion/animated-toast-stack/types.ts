import type { ReactNode } from "react";

export type ToastStatus = "neutral" | "info" | "loading" | "success" | "error";
export type ToastPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export type AnimatedToastAction = {
  /** Text of the action button under the description. */
  label: ReactNode;
  /** Fires when the action button is pressed, with the toast it belongs to. */
  onClick: (toast: AnimatedToast) => void;
};

export type AnimatedToast = {
  /** Unique key, used to update or dismiss the toast. */
  id: string;
  /** Main line, shown in the closed island and the open list. */
  title: ReactNode;
  /** Muted second line, up to 2 lines, hidden in the closed island. */
  description?: (ReactNode) | undefined;
  /** Sets the icon and its colour; `loading` spins the icon. Default: `neutral` */
  status?: (ToastStatus) | undefined;
  /** Icon in the leading chip, used when the stack's `icons` has none for the status. */
  icon?: (ReactNode) | undefined;
  /** Optional button shown under the description. */
  action?: (AnimatedToastAction) | undefined;
  /** Multiple actions when a host message offers more than one next step. */
  actions?: readonly AnimatedToastAction[] | undefined;
  /** Time before the toast closes, in ms; 0 keeps it open. Default: the stack's `defaultDuration` */
  duration?: (number) | undefined;
  /** Set to false to hide the close button. Default: true */
  dismissible?: (boolean) | undefined;
  /** When the countdown started, in ms since epoch. Set by the stack. */
  createdAt?: (number) | undefined;
};

export type ToastInput = Omit<AnimatedToast, "id" | "createdAt"> & {
  id?: (string) | undefined;
};

export type ToastClassNames = {
  /** The anchored layer the island sits in. */
  root?: (string) | undefined;
  /** One row of the open list. */
  item?: (string) | undefined;
  /** The island itself. */
  surface?: (string) | undefined;
  /** The round chip around the status icon. */
  iconWrap?: (string) | undefined;
  /** The column holding the title, description and action. */
  content?: (string) | undefined;
  /** The title text. */
  title?: (string) | undefined;
  /** The description text. */
  description?: (string) | undefined;
  /** The action button. */
  action?: (string) | undefined;
  /** The close button. */
  close?: (string) | undefined;
  /** Not applied yet; the toast has no progress bar. */
  progress?: (string) | undefined;
};

export interface UseAnimatedToastStackOptions {
  /** Toasts in the stack on first render. */
  initialToasts?: (ToastInput[]) | undefined;
  /** Time before a toast without its own `duration` closes, in ms. Default: 4200 */
  defaultDuration?: (number) | undefined;
  /** Most toasts kept. Older ones drop off when a new one arrives. */
  limit?: (number) | undefined;
}
