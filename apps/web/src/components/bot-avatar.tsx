/** Small deterministic avatar, consistent in all bot views. */
import { BotIcon } from "lucide-react";
const colors = ["bg-violet-200 text-violet-700", "bg-sky-200 text-sky-700", "bg-amber-200 text-amber-700", "bg-teal-200 text-teal-700", "bg-rose-200 text-rose-700"];
export function BotAvatar({ id, size = 40 }: { id: string; size?: number }) {
  const hash = Array.from(id).reduce((value, char) => value + char.charCodeAt(0), 0);
  return <span aria-hidden="true" style={{ width: size, height: size }} className={`inline-flex shrink-0 items-center justify-center rounded-[36%] ${colors[hash % colors.length]}`}><BotIcon size={size * 0.57} /></span>;
}
