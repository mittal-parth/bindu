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

/** Cap each bubble's width and give the two speakers distinct neutral surfaces. */
export const MessageContent = ({
  children,
  className,
  ...props
}: MessageContentProps) => (
  <div
    className={cn(
      "flex w-fit min-w-0 max-w-[85%] flex-col gap-2 overflow-hidden wrap-anywhere rounded-xl bg-[#eeeeee] px-3 py-3 text-sm text-foreground md:max-w-[min(34rem,72%)] dark:bg-zinc-800 dark:text-zinc-100",
      "group-[.is-user]:bg-zinc-200 dark:group-[.is-user]:bg-zinc-700",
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
