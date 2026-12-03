import type { HTMLAttributes } from "react";
import { Streamdown } from "streamdown";
import { cn } from "@/lib/utils";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: "user" | "assistant";
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full flex-col gap-2",
      from === "user" ? "is-user items-end" : "is-assistant items-start",
      className,
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

/**
 * The words of one turn, as a bubble.
 * The person's bubble is black and sits on the right. The bot's is gray and sits on the left.
 */
export const MessageContent = ({
  children,
  className,
  ...props
}: MessageContentProps) => (
  <div
    className={cn(
      "is-user:dark flex w-fit min-w-0 max-w-[75%] flex-col gap-2 overflow-hidden rounded-xl px-3 py-3 text-sm",
      "group-[.is-user]:bg-black group-[.is-user]:text-white",
      "dark:group-[.is-user]:outline dark:group-[.is-user]:outline-1 dark:group-[.is-user]:-outline-offset-1 dark:group-[.is-user]:outline-white/25",
      "group-[.is-assistant]:bg-[#eeeeee] group-[.is-assistant]:text-foreground",
      "dark:group-[.is-assistant]:bg-zinc-800 dark:group-[.is-assistant]:text-zinc-100",
      className,
    )}
    {...props}
  >
    {children}
  </div>
);

/** Render streamed assistant text and keep browser images in the artifact viewer. */
export const MessageResponse = ({ children, streaming }: { children: string; streaming: boolean }) => (
  <Streamdown
    className="min-w-0 wrap-anywhere"
    disallowedElements={["img"]}
    mode={streaming ? "streaming" : "static"}
    skipHtml
  >
    {children}
  </Streamdown>
);
