import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AppShell } from "../components/AppShell.js";
import { defaultBrandKit, type BrandKit } from "@veyso/core";
import { BrandKitPanel } from "../settings/BrandKit.js";
import { BrandWebsite } from "../settings/BrandWebsite.js";
import { api, type SettingsView } from "../api.js";
import { capture } from "../lib/posthog.js";

/**
 * What this page is for.
 *
 * Provider keys and models are not here. They are read from the environment —
 * `ANTHROPIC_API_KEY`, `SCRIPT_MODEL` and the rest — which an install already
 * has to set for the worker to run at all. A form that could disagree with the
 * machine it runs on is a second place to look when a generation fails, and the
 * first place people look is the wrong one.
 *
 * What remains is what belongs to the install rather than to the environment:
 * how videos should look and sound.
 */
export const Settings: React.FC = () => {
  const [brandKit, setBrandKit] = useState<BrandKit>(defaultBrandKit);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api
      .settings()
      .then((current) => {
        setSettings(current);
        setBrandKit(current.brandKit);
      })
      .catch((cause: Error) => setError(cause.message));
  }, []);

  const dirty = useMemo(() => {
    if (!settings) return false;
    // Compared whole, because that is how it is edited and saved. A palette has
    // no field worth diffing on its own.
    return JSON.stringify(brandKit) !== JSON.stringify(settings.brandKit);
  }, [settings, brandKit]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      setSettings(await api.saveSettings({ brandKit }));
      capture("brand_kit_saved");
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2600);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell
      breadcrumb={
        <>
          <span className="text-ink-400">/</span>
          <Link to="/dashboard" className="hover:text-ink-100">
            Projects
          </Link>
          <span className="text-ink-400">/</span>
          <span className="font-medium text-ink-100">Settings</span>
        </>
      }
    >
      <div className="mx-auto flex w-full max-w-[860px] gap-7 pb-8">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          {error ? <p className="text-[12px] text-signal-bad">{error}</p> : null}

          {/* Above the kit, because it is the thing that fills the kit in.
              Underneath it read as an afterthought — somebody scrolled past
              every colour, set them by hand, and then met the control that
              would have done it. Top-down is also the order onboarding
              asks in, so the page matches how the kit was made. */}
          <BrandWebsite kit={brandKit} onChange={setBrandKit} />
          <BrandKitPanel kit={brandKit} onChange={setBrandKit} />
          <div className="flex items-center justify-end gap-3">
            {saved ? <span className="text-[12px] text-signal-ok">Saved</span> : null}
            <button className="btn btn-primary" disabled={!dirty || busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save settings"}
            </button>
          </div>
        </div>
      </div>
    </AppShell>
  );
};
