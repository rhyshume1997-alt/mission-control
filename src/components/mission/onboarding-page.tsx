import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMission } from "@/lib/mission/store";

const steps = ["Scope", "Operator", "Hardware", "Display", "Lock"] as const;

export function OnboardingPage() {
  const navigate = useNavigate();
  const devices = useMission((state) => state.devices);
  const setOperatorName = useMission((state) => state.setOperatorName);
  const setDataMode = useMission((state) => state.setDataMode);
  const setTheme = useMission((state) => state.setTheme);
  const setOnboarded = useMission((state) => state.setOnboarded);
  const setTablet = useMission((state) => state.setTablet);
  const pushAudit = useMission((state) => state.pushAudit);
  const [step, setStep] = useState(0);
  const [name, setName] = useState("Operator");
  const [mode, setMode] = useState<"demo" | "actual">("demo");
  const [theme, setThemeChoice] = useState<"dark" | "light">("dark");
  const [dim, setDim] = useState(0);

  function finish(skipped: boolean) {
    if (!skipped) {
      setOperatorName(name);
      setDataMode(mode);
      setTheme(theme);
      setTablet({ dim });
    }
    setOnboarded(true);
    pushAudit(skipped ? "Setup skipped" : "Setup finished", skipped ? "Defaults kept" : name);
    void navigate({ to: "/" });
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center px-4 py-10">
      <p className="font-mono text-xs text-accent">MC-01 · setup {step + 1} / {steps.length}</p>
      <h1 className="mt-2 text-2xl font-medium tracking-tight">{steps[step]}</h1>
      <div className="mt-4 text-sm text-muted">
        {step === 0 ? (
          <p>
            Mission Control is your private command centre: chat with AI tools, run missions and agent jobs
            you approve, watch your machines through collectors, and keep each business separate. Every live
            connection starts off, and demonstration data is always labelled.
          </p>
        ) : null}
        {step === 1 ? (
          <label className="grid gap-2">
            <span>What should the panel call you? This is not a login.</span>
            <Label className="sr-only">Operator name</Label>
            <Input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
        ) : null}
        {step === 2 ? (
          <ul className="grid gap-2">
            {devices
              .filter((device) => device.protected)
              .map((device) => (
                <li key={device.id} className="rounded-2xl border border-border px-3 py-2">
                  <span className="text-fg">{device.name}</span>
                  <span className="mt-1 block text-xs">{device.hardware}</span>
                </li>
              ))}
            <li>You can edit these records after setup. Editing them still does not connect them.</li>
          </ul>
        ) : null}
        {step === 3 ? (
          <div className="grid gap-3">
            <div className="flex gap-2">
              <Button variant={mode === "demo" ? "default" : "secondary"} onClick={() => setMode("demo")}>
                Demonstration
              </Button>
              <Button variant={mode === "actual" ? "default" : "secondary"} onClick={() => setMode("actual")}>
                Actual only
              </Button>
            </div>
            <div className="flex gap-2">
              <Button variant={theme === "dark" ? "default" : "secondary"} onClick={() => setThemeChoice("dark")}>
                Dark
              </Button>
              <Button variant={theme === "light" ? "default" : "secondary"} onClick={() => setThemeChoice("light")}>
                Light
              </Button>
            </div>
            <label className="grid gap-1">
              Tablet dimming
              <input
                type="range"
                min={0}
                max={70}
                value={Math.round(dim * 100)}
                onChange={(event) => setDim(Number(event.target.value) / 100)}
              />
            </label>
          </div>
        ) : null}
        {step === 4 ? (
          <ul className="grid gap-2">
            <li>Keys you add on Connections stay on the server, in files only the service can read. They are never shown again.</li>
            <li>Mission Control has no deploy, email or n8n-run feature of its own, and no Wake on LAN sender. Agent jobs you start run with the access you give them.</li>
            <li>Every live capability starts off. Settings shows System readiness, the capability register and the commissioning steps for each one.</li>
            <li>Machine monitoring is read only.</li>
            <li>It is designed to run on the Lenovo, so it keeps going when the desktop is off.</li>
          </ul>
        ) : null}
      </div>
      <div className="mt-8 flex flex-wrap gap-2">
        {step > 0 ? (
          <Button variant="secondary" onClick={() => setStep((value) => value - 1)}>
            Back
          </Button>
        ) : null}
        {step < steps.length - 1 ? (
          <Button onClick={() => setStep((value) => value + 1)}>Continue</Button>
        ) : (
          <Button onClick={() => finish(false)}>Enter Mission Control</Button>
        )}
        <Button variant="ghost" onClick={() => finish(true)}>
          Skip
        </Button>
      </div>
    </main>
  );
}
