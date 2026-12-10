import { useState, type ReactNode } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  ArrowRightIcon,
  Button,
  ChevronDownIcon,
  CloseIcon,
  Dialog,
  Divider,
  Field,
  Input,
  Menu,
  OtpInput,
  SuccessCheck,
  Switch,
  Tabs,
  Tooltip,
} from "../components/ui";

/**
 * Component gallery for building and checking the UI kit. Development only:
 * production builds answer 404.
 */
export const Route = createFileRoute("/dev/ui")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: UiKitPage,
});

function UiKitPage() {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [code, setCode] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [checkKey, setCheckKey] = useState(0);

  return (
    <main className="mx-auto flex min-h-dvh max-w-[720px] flex-col gap-12 px-5 py-16">
      <header className="flex flex-col gap-2">
        <h1 className="text-[36px] leading-[1.1] font-medium tracking-[-0.035em]">UI kit</h1>
        <p className="text-[15.5px] text-ink-secondary">Every component in apps/web/src/components/ui, in each state.</p>
      </header>

      <Section title="Buttons">
        <div className="flex flex-wrap items-center gap-3">
          <Button arrow>Continue</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="quiet">Quiet</Button>
          <Button loading>Saving</Button>
          <Button disabled>Disabled</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="md" arrow>
            Medium
          </Button>
          <Button size="sm" variant="ghost">
            Small
          </Button>
          <Tooltip content="Close the panel">
            <Button iconOnly variant="ghost" size="md" aria-label="Close the panel">
              <CloseIcon aria-hidden />
            </Button>
          </Tooltip>
          <Tooltip content="Next step" side="bottom">
            <Button iconOnly size="sm" aria-label="Next step">
              <ArrowRightIcon aria-hidden />
            </Button>
          </Tooltip>
        </div>
      </Section>

      <Section title="Fields">
        <Field label="Email" help="We never share it." error={error} errorKey={attempt}>
          <Input type="email" placeholder="you@company.com" onChange={() => setError(null)} />
        </Field>
        <div className="flex gap-3">
          <Button
            size="md"
            variant="ghost"
            onClick={() => {
              setAttempt((n) => n + 1);
              setError("Enter a valid email address.");
            }}
          >
            Show error
          </Button>
        </div>
        <Divider>or with email</Divider>
        <Field label="6-digit code">
          <OtpInput value={code} onChange={setCode} />
        </Field>
      </Section>

      <Section title="Switch and tabs">
        <Switch label="Daily digest" description="A morning summary from your crew." defaultChecked />
        <Switch label="Disabled" disabled />
        <Tabs
          aria-label="View"
          items={[
            { value: "inbox", label: "Inbox", panel: <p className="text-ink-secondary">Inbox panel</p> },
            { value: "threads", label: "Threads", panel: <p className="text-ink-secondary">Threads panel</p> },
            { value: "routines", label: "Routines", panel: <p className="text-ink-secondary">Routines panel</p> },
          ]}
        />
      </Section>

      <Section title="Menu, dialog, toast">
        <div className="flex flex-wrap items-center gap-3">
          <Menu
            trigger={
              <Button variant="ghost" size="md">
                Actions <ChevronDownIcon aria-hidden />
              </Button>
            }
            items={[
              { label: "Rename", onSelect: () => toast("Renamed") },
              { label: "Duplicate", onSelect: () => toast("Duplicated") },
              "separator",
              { label: "Delete", destructive: true, onSelect: () => setDialogOpen(true) },
            ]}
          />
          <Dialog
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            trigger={
              <Button variant="ghost" size="md">
                Open dialog
              </Button>
            }
            title="Delete this routine?"
            description="Scout stops running it and its history is removed. You can't undo this."
            actions={
              <>
                <Button variant="quiet" size="md" onClick={() => setDialogOpen(false)}>
                  Cancel
                </Button>
                <Button size="md" onClick={() => setDialogOpen(false)}>
                  Delete routine
                </Button>
              </>
            }
          />
          <Button variant="ghost" size="md" onClick={() => toast.success("Saved", { description: "Your crew sees the change now." })}>
            Show toast
          </Button>
          <Button variant="ghost" size="md" onClick={() => toast.error("Couldn't save", { duration: Number.POSITIVE_INFINITY })}>
            Show error toast
          </Button>
        </div>
      </Section>

      <Section title="Success check">
        <div className="flex items-center gap-4 text-live">
          <SuccessCheck key={checkKey} />
          <Button variant="quiet" size="sm" onClick={() => setCheckKey((k) => k + 1)}>
            Replay
          </Button>
        </div>
      </Section>
    </main>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-5">
      <h2 className="text-[13px] font-semibold tracking-[0.02em] text-ink-muted">{title}</h2>
      {children}
    </section>
  );
}
