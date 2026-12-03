"use client";

/**
 * A bot’s preset avatar, with material, color and shape choices.
 * Each picture is an open-bot-avatar object mounted live: it has volume,
 * blinks, and looks toward the pointer. The same rows appear when a bot is
 * created and when its avatar is changed.
 */
import { cn } from "cn";
import { fluffy } from "open-bot-avatar/materials/fluffy";
import { glass } from "open-bot-avatar/materials/glass";
import type { AvatarState } from "open-bot-avatar";
import { useEffect, useRef } from "react";
import {
  mountAvatar,
  type AvatarOptions,
  type MountedAvatar,
} from "open-bot-avatar/dom";
import {
  avatarColors,
  avatarDefinition,
  avatarShapes,
  avatarMaterials,
  type AvatarMaterial,
  type BotAvatar,
} from "@bindu/contracts/avatar";

const materials = { flat: "flat", fluffy, glass } as const;

/**
 * The picture of one bot, for the sidebar, the header, the picker, and a reply
 * that is still being written. A mood and a look let that reply glance around
 * without changing the stored picture.
 */
export function BotAvatar({
  avatar,
  size,
  className,
  state = "idle",
  mood = "neutral",
  followPointer = true,
  still = false,
  lookAt,
}: {
  avatar: BotAvatar;
  size: number;
  className?: string;
  state?: AvatarState;
  mood?: AvatarOptions["mood"];
  /** Use a stronger body turn and shift on larger, interactive avatars. */
  followPointer?: boolean | "expressive";
  still?: boolean;
  lookAt?: { x: number; y: number } | null;
}) {
  return (
    <LiveAvatar
      className={className}
      color={avatar.color}
      data-color={avatar.color}
      data-state={state}
      data-material={avatar.material ?? "flat"}
      material={materials[avatar.material ?? "flat"]}
      state={state}
      data-shape={avatar.shape}
      definition={avatarDefinition(avatar.shape)}
      followPointer={followPointer}
      still={still}
      label=""
      lookAt={lookAt}
      mood={mood}
      size={size}
    />
  );
}

/**
 * The material, color and shape rows with the live picture above them.
 * Choosing any of them updates the picture. Nothing here is generated or uploaded.
 */
export function AvatarPicker({
  avatar,
  onChange,
  disabled = false,
  previewSize = 144,
}: {
  avatar: BotAvatar;
  onChange: (avatar: BotAvatar) => void;
  disabled?: boolean;
  previewSize?: number;
}) {
  return (
    <div className="flex flex-col items-center gap-3">
      <div data-testid="avatar-preview"><BotAvatar avatar={avatar} size={previewSize} /></div>
      <div aria-label="Material" role="radiogroup" className="flex justify-center gap-2">
        {avatarMaterials.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-label={item.name}
            aria-checked={(avatar.material ?? "flat") === item.id}
            disabled={disabled}
            onClick={() => onChange({ ...avatar, material: item.id })}
            className={cn("flex min-w-20 flex-col items-center rounded-lg border px-2 py-1 text-xs hover:bg-muted", (avatar.material ?? "flat") === item.id && "ring-2 ring-ring ring-offset-1")}
          >
            <BotAvatar avatar={{ ...avatar, material: item.id }} size={38} still />
            <span>{item.name}</span>
          </button>
        ))}
      </div>
      <div
        aria-label="Color"
        className="flex flex-wrap justify-center gap-2.5"
        role="radiogroup"
      >
        {avatarColors.map((color) => {
          const selected = color.value === avatar.color;
          return (
            <button
              aria-checked={selected}
              aria-label={color.name}
              className="size-6 rounded-full"
              disabled={disabled}
              key={color.value}
              onClick={() => onChange({ ...avatar, color: color.value })}
              role="radio"
              style={{
                backgroundColor: color.value,
                boxShadow: selected
                  ? `0 0 0 2px var(--background), 0 0 0 4px ${color.value}`
                  : undefined,
              }}
              type="button"
            />
          );
        })}
      </div>
      <div
        aria-label="Shape"
        className="flex flex-wrap justify-center gap-2"
        role="radiogroup"
      >
        {avatarShapes.map((shape) => {
          const selected = shape.id === avatar.shape;
          return (
            <button
              aria-checked={selected}
              aria-label={shape.name}
              className={cn(
                "rounded-lg p-1",
                selected &&
                  "ring-2 ring-ring ring-offset-2 ring-offset-background",
              )}
              disabled={disabled}
              key={shape.id}
              onClick={() => onChange({ ...avatar, shape: shape.id })}
              role="radio"
              type="button"
            >
              <BotAvatar
                avatar={{ shape: shape.id, color: avatar.color }}
                size={34}
                still
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Mounts one live avatar and keeps it in step with the chosen picture.
 * The host is decorative; the control around it carries the name.
 */
function LiveAvatar({
  size,
  className,
  "data-shape": dataShape,
  "data-color": dataColor,
  "data-state": dataState,
  "data-material": dataMaterial,
  definition,
  color,
  followPointer,
  still,
  label,
  material,
  state,
  mood,
  lookAt,
}: Omit<AvatarOptions, "followPointer"> & {
  followPointer: boolean | "expressive";
  size: number;
  className?: string;
  "data-shape": string;
  "data-color": string;
  "data-state": AvatarState;
  "data-material": AvatarMaterial;
}) {
  const host = useRef<HTMLDivElement>(null);
  const mounted = useRef<MountedAvatar | null>(null);

  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    // A new picture replaces the mounted one. A state, mood or look updates the
    // one already on screen, so a glance does not restart the blink.
    const avatar = mountAvatar(element, {
      definition,
      color,
      followPointer: followPointer === true,
      still,
      label,
      material,
      state,
      ...(mood !== undefined ? { mood } : {}),
      ...(lookAt !== undefined ? { lookAt } : {}),
    });
    mounted.current = avatar;
    const anchor = element.parentElement;
    const stopTracking = followPointer === "expressive" && !still && anchor
      ? trackExpressivePointer(anchor, element, avatar)
      : undefined;
    return () => {
      stopTracking?.();
      avatar.destroy();
      mounted.current = null;
    };
    // State, mood and lookAt are applied by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [definition, color, followPointer, still, label, material]);

  useEffect(() => {
    mounted.current?.update({
      state,
      ...(mood !== undefined ? { mood } : {}),
      ...(lookAt !== undefined ? { lookAt } : {}),
    });
  }, [state, mood, lookAt]);

  return (
    <div
      className={cn("inline-block shrink-0", className)}
      data-color={dataColor}
      data-state={dataState}
      data-material={dataMaterial}
      data-shape={dataShape}
      style={{ width: size, height: size }}
    >
      <div ref={host} aria-hidden className="pointer-events-none size-full motion-safe:transition-transform motion-safe:duration-100 motion-safe:ease-out" />
    </div>
  );
}

/** Turn and shift the avatar toward nearby motion using its stationary box as the origin. */
function trackExpressivePointer(anchor: HTMLElement, element: HTMLElement, avatar: MountedAvatar) {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;
  let pointer: PointerEvent | undefined;

  function draw() {
    frame = 0;
    if (!pointer) return;
    const box = anchor.getBoundingClientRect();
    if (!box.width) return;
    const reach = box.width * 0.55;
    const x = Math.tanh((pointer.clientX - box.left - box.width / 2) / reach);
    const y = Math.tanh((pointer.clientY - box.top - box.height / 2) / reach);
    // Keep the picker's gaze range and make nearby movement easier to see.
    const shift = box.width * 0.08;
    avatar.update({ lookAt: { x, y } });
    element.style.transform = `translate(${x * shift}px, ${y * shift}px)`;
  }

  function move(event: PointerEvent) {
    if (event.pointerType === "touch" || reducedMotion.matches) return;
    pointer = event;
    if (!frame) frame = window.requestAnimationFrame(draw);
  }

  function reset() {
    window.cancelAnimationFrame(frame);
    frame = 0;
    pointer = undefined;
    avatar.update({ lookAt: null });
    element.style.transform = "";
  }

  function leave(event: PointerEvent) {
    if (!event.relatedTarget) reset();
  }

  function updateMotionPreference(event: MediaQueryListEvent) {
    // Enabling motion can race with a new pointer event that has already queued a frame.
    if (event.matches) reset();
  }

  window.addEventListener("pointermove", move, { passive: true });
  window.addEventListener("pointerout", leave);
  window.addEventListener("blur", reset);
  reducedMotion.addEventListener("change", updateMotionPreference);
  return () => {
    window.cancelAnimationFrame(frame);
    element.style.transform = "";
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerout", leave);
    window.removeEventListener("blur", reset);
    reducedMotion.removeEventListener("change", updateMotionPreference);
  };
}
