import { useRef, useState } from "react";
import { interestEndpoint } from "../appUrl";
import { SUPPORT_EMAIL } from "../legal/content";

/**
 * Self-hosting, as an interest form rather than a download link.
 *
 * The plan is real and the software is open, but "Run it myself" pointed at a
 * repository and left somebody to work out the rest alone — which collects
 * nothing and helps nobody. Asking who is interested is worth more to both
 * sides while the self-hosted path is still being shaped.
 *
 * There is no backend behind this site — it is a static bundle on nginx — so
 * the form posts to the API, at /api/interest on the portal's origin, which is
 * derived from the address the rest of the page already uses. The API holds the
 * destination as a secret and forwards; nothing about where it really goes is
 * readable from this page, which matters because the page is public and a
 * webhook put in front of it would be too.
 *
 * Anything that goes wrong — no destination configured, the API down, a
 * rejected send — ends at the same place: the support address, in the error
 * rather than only in the footer, so somebody who has just filled in four
 * fields is not left looking for it.
 */
interface Details {
  name: string;
  email: string;
  company: string;
  notes: string;
}

export function SelfHostInterest() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = () => {
    setSent(false);
    setError(null);
    dialog.current?.showModal();
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;

    const form = new FormData(event.currentTarget);
    const details: Details = {
      name: String(form.get("name") ?? ""),
      email: String(form.get("email") ?? ""),
      company: String(form.get("company") ?? ""),
      notes: String(form.get("notes") ?? ""),
    };

    const target = interestEndpoint();

    setBusy(true);
    setError(null);
    try {
      const response = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ ...details, source: "site:self-hosted" }),
      });
      if (!response.ok) throw new Error(`The form could not be sent (${response.status}).`);
      setSent(true);
    } catch (cause) {
      // The address is in the message rather than only in the footer: somebody
      // who has just filled in four fields should not have to go looking.
      setError(`${(cause as Error).message} Email ${SUPPORT_EMAIL} and we will pick it up.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className="btn btn--ghost" onClick={open} data-cta="plan-selfhost">
        Tell us you are interested
      </button>

      <dialog className="interest" ref={dialog}>
        <form method="dialog" className="interest__close">
          <button aria-label="Close">×</button>
        </form>

        {sent ? (
          <>
            <h3 className="interest__h">Thank you — that is enough to go on.</h3>
            <p className="interest__p">
              Self-hosting is not open to everyone yet. We will write when it is, and what you have told us shapes the
              order things get built in.
            </p>
            <form method="dialog">
              <button className="btn btn--primary">Close</button>
            </form>
          </>
        ) : (
          <>
            <h3 className="interest__h">Run Veyso yourself</h3>
            <p className="interest__p">
              Your keys, your machine, the footage never leaving it. We are opening this to a few teams at a time — tell
              us about yours and we will be in touch.
            </p>

            <form className="interest__form" onSubmit={(event) => void submit(event)}>
              <label className="interest__field">
                <span>Name</span>
                <input name="name" required autoComplete="name" />
              </label>
              <label className="interest__field">
                <span>Work email</span>
                <input name="email" type="email" required autoComplete="email" placeholder="you@company.com" />
              </label>
              <label className="interest__field">
                <span>Company</span>
                <input name="company" autoComplete="organization" />
              </label>
              <label className="interest__field">
                <span>What are you hoping to run it for?</span>
                <textarea name="notes" rows={3} placeholder="Optional — but it is the part we read first." />
              </label>

              {error ? <p className="interest__error">{error}</p> : null}

              <button className="btn btn--primary" type="submit" disabled={busy}>
                {busy ? "Sending…" : "Send"}
              </button>
            </form>
          </>
        )}
      </dialog>
    </>
  );
}
