"use client";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";

export function ToastDemo() {
  return (
    <div className="flex flex-wrap gap-3">
      <Button
        size="sm"
        variant="secondary"
        onClick={() => toast.success("Seats held for 5 minutes", { description: "C7 and C8 are yours until 19:04 IST." })}
      >
        Success toast
      </Button>
      <Button
        size="sm"
        variant="secondary"
        onClick={() =>
          toast.error("Payment didn't go through", {
            description: "Your bank declined the card. Your seats are still held.",
            action: { label: "Retry", onClick: () => undefined },
          })
        }
      >
        Error toast
      </Button>
      <Button size="sm" variant="secondary" onClick={() => toast("Reconnected", { description: "Seat map is live again." })}>
        Neutral toast
      </Button>
    </div>
  );
}
