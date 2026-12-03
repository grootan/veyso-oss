import React, { useState } from "react";

/** The email card over the poster. Resolves with the gate token once the address is accepted. */
export function Gate(props: { slug: string; title: string; language: string; onToken: (token: string) => void }) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/public/shares/${props.slug}/leads`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, language: props.language }),
      });
      if (response.status === 400) setError("Enter a valid email");
      else if (!response.ok) setError("Something went wrong. Try again.");
      else props.onToken(((await response.json()) as { token: string }).token);
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pl-gate">
      <form onSubmit={submit} noValidate>
        <h2>{props.title}</h2>
        <label htmlFor="pl-email">Email</label>
        <input
          id="pl-email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "pl-email-error" : undefined}
          required
        />
        {error && (
          <span id="pl-email-error" className="pl-error" role="alert">
            {error}
          </span>
        )}
        <button type="submit" disabled={busy}>
          Watch
        </button>
        <small>Your email is shared with the video&apos;s owner.</small>
      </form>
    </div>
  );
}
