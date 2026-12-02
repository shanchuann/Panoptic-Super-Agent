"use client";
// Adapted from beui.dev/components/blocks/wallet-card.

import { Eye, EyeOff } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ActionSwapText } from "../action-swap.tsx";
import { cn } from "../../../lib/utils.ts";

type WalletCardProps = {
  label: string;
  value: string;
  showValue: string;
  hideValue: string;
  children?: ReactNode;
  className?: string;
};

/**
 * Wallet Card’s balance reveal for a recorded metric, with an optional breakdown.
 * @param props - formatted display value, privacy labels and supporting content.
 * @returns the metric card.
 */
export function WalletCard({ label, value, showValue, hideValue, children, className }: WalletCardProps) {
  const [hidden, setHidden] = useState(false);
  return (
    <section aria-label={label} className={cn("relative w-full overflow-hidden rounded-4xl border border-border bg-card p-6", className)}>
      <div className="flex flex-col items-center text-center">
        <div className="flex items-center gap-1.5">
          <p className="text-xs text-muted-foreground">{label}</p>
          <button type="button" onClick={() => setHidden(!hidden)} aria-label={hidden ? showValue : hideValue}
            aria-pressed={hidden} className="text-muted-foreground transition-colors hover:text-foreground">
            {hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          </button>
        </div>
        <ActionSwapText value={hidden ? "hidden" : value} animation="cascade" className="text-3xl font-semibold text-foreground">
          {hidden ? "*******" : value}
        </ActionSwapText>
      </div>
      {children !== undefined && <div className="mt-4" inert={hidden} style={{ visibility: hidden ? "hidden" : "visible" }}>{children}</div>}
    </section>
  );
}
