"use client";

/**
 * Choose a light or dark palette, or follow the system.
 * The root layout's boot script has already painted the saved choice.
 * This keeps that choice after React loads, and follows the operating
 * system for as long as System stays selected.
 */
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import {
  applyTheme,
  readStoredThemeChoice,
  saveThemeChoice,
  serverThemeChoice,
  subscribeToTheme,
  themeChoices,
  type ThemeChoice,
} from "@/lib/theme";
import { PenIcon } from "./bindu-art";
import { ChevronDown, MoonIcon, SunIcon } from "lucide-react";
import { useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";

/** The words shown for each choice. */
function themeLabel(choice: ThemeChoice): string {
  switch (choice) {
    case "light":
      return "Light";
    case "dark":
      return "Dark";
    case "system":
      return "System";
    default: {
      const exhaustive: never = choice;
      return exhaustive;
    }
  }
}

/** The mark on the closed control, so the current choice is visible without the menu. */
function ThemeIcon({ choice }: { choice: ThemeChoice }): ReactNode {
  switch (choice) {
    case "light":
      return <SunIcon />;
    case "dark":
      return <MoonIcon />;
    case "system":
      return <PenIcon name="screen" />;
    default: {
      const exhaustive: never = choice;
      return exhaustive;
    }
  }
}

/** Follow system changes even while the settings dialog is closed. */
export function useThemeSync(enabled = true) {
  const choice = useSyncExternalStore(
    subscribeToTheme,
    readStoredThemeChoice,
    serverThemeChoice,
  );

  useLayoutEffect(() => {
    if (!enabled) return;
    const stored = readStoredThemeChoice();
    applyTheme(stored);
    if (stored !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const followSystem = () => applyTheme("system");
    media.addEventListener("change", followSystem);
    return () => media.removeEventListener("change", followSystem);
  }, [choice, enabled]);
  return choice;
}

export function ThemeToggle({ className, labelled }: { className?: string; labelled?: boolean }) {
  const choice = useThemeSync(!labelled);

  function select(next: string) {
    switch (next) {
      case "light":
      case "dark":
      case "system":
        saveThemeChoice(next);
        return;
      default:
        return;
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={`Appearance: ${themeLabel(choice)}`}
          className={cn(labelled ? "h-10 rounded-xl border-border bg-background px-3" : "size-11 rounded-full sm:size-10 sm:border-border sm:bg-card", className)}
          size={labelled ? "default" : "icon-lg"}
          type="button"
          variant="ghost"
        >
          <ThemeIcon choice={choice} />
          {labelled && <>{themeLabel(choice)}<ChevronDown /></>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 rounded-2xl p-2" sideOffset={8}>
        <DropdownMenuLabel className="text-muted-foreground">Appearance</DropdownMenuLabel>
        <DropdownMenuRadioGroup aria-label="Appearance" onValueChange={select} value={choice}>
          {themeChoices.map((item) => (
            <DropdownMenuRadioItem className="h-10 gap-3 rounded-lg" key={item} value={item}>
              <ThemeIcon choice={item} />
              {themeLabel(item)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Appearance stays available outside the authenticated chat. */
export function AppHeader({ title }: { title: string }) {
  return (
    <header className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
      <h1 className="text-sm font-medium">{title}</h1>
      <ThemeToggle className="ml-auto" />
    </header>
  );
}
