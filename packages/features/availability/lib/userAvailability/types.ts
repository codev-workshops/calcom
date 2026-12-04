import type { OutOfOfficeEntry, OutOfOfficeReason, User } from "@calcom/prisma/client";

export type OutOfOfficeDay = Pick<OutOfOfficeEntry, "id" | "start" | "end" | "notes" | "showNotePublicly"> & {
  user: Pick<User, "id" | "name">;
  toUser: Pick<User, "id" | "username" | "name"> | null;
  reason: Pick<OutOfOfficeReason, "id" | "emoji" | "reason"> | null;
};

export interface IFromUser {
  id: number;
  displayName: string | null;
}

export interface IToUser {
  id: number;
  username: string | null;
  displayName: string | null;
}

export interface IOutOfOfficeData {
  [key: string]: {
    fromUser: IFromUser | null;
    toUser?: IToUser | null;
    reason?: string | null;
    emoji?: string | null;
    notes?: string | null;
    showNotePublicly?: boolean;
  };
}
