"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useSyncExternalStore, useTransition, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { ApiError } from "@/lib/api/client";
import { api } from "@/lib/api/endpoints";
import { safeNextPath } from "@/lib/session/next-path";
import { signIn } from "@/lib/session/session";

type Mode = "login" | "register";
type Errors = { email?: string; password?: string; form?: ReactNode };

// The API's limits (bcrypt reads at most 72 bytes); checked here first so
// the common mistakes get an answer without a round trip.
const MIN_PASSWORD_BYTES = 8;
const MAX_PASSWORD_BYTES = 72;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validate(mode: Mode, email: string, password: string): Errors {
  const errors: Errors = {};
  if (!email) errors.email = "Enter your email address.";
  else if (!EMAIL_SHAPE.test(email)) errors.email = "That does not look like an email address.";
  if (!password) errors.password = "Enter your password.";
  else if (mode === "register") {
    const bytes = new TextEncoder().encode(password).length;
    if (bytes < MIN_PASSWORD_BYTES) errors.password = `Use at least ${MIN_PASSWORD_BYTES} characters.`;
    else if (bytes > MAX_PASSWORD_BYTES) errors.password = `Use at most ${MAX_PASSWORD_BYTES} bytes.`;
  }
  return errors;
}

/** The query string as it is now, read when needed rather than through a hook. */
function nextParam(): string | null {
  return new URLSearchParams(window.location.search).get("next");
}

// The query string cannot change under a mounted page (a navigation
// remounts it), so there is nothing to subscribe to. The server render has
// no query string; the client reads the real one after hydration.
const noSubscribe = () => () => undefined;
const readNext = () => safeNextPath(nextParam());
const serverNext = () => "/";

function describe(error: unknown, mode: Mode, switchHref: string): Errors {
  if (!(error instanceof ApiError)) return { form: "Something went wrong. Try again." };
  if (error.isTransient) {
    return { form: "The API did not answer. It may be waking up after a quiet spell; try again in a moment." };
  }
  if (error.status === 401) return { form: "That email and password do not match an account." };
  if (error.code === "email_taken") {
    return {
      email: "An account with this email already exists.",
      form: (
        <>
          Already registered?{" "}
          <Link href={switchHref} className="underline underline-offset-4">
            Sign in instead
          </Link>
          .
        </>
      ),
    };
  }
  if (error.code === "rate_limited") {
    const wait = Number(error.extensions.retry_after);
    return {
      form: Number.isFinite(wait)
        ? `Too many attempts from this network. Try again in ${Math.ceil(wait)} seconds.`
        : "Too many attempts from this network. Try again in a minute.",
    };
  }
  if (error.code === "validation_error") {
    const errors: Errors = {};
    const items = Array.isArray(error.extensions.errors) ? error.extensions.errors : [];
    for (const item of items as { loc?: unknown[]; msg?: string }[]) {
      const field = item.loc?.at(-1);
      if (field === "email") errors.email = "That does not look like an email address.";
      if (field === "password") {
        errors.password =
          mode === "register"
            ? `Use ${MIN_PASSWORD_BYTES} to ${MAX_PASSWORD_BYTES} characters.`
            : "That password is too long to be one of ours.";
      }
    }
    return errors.email || errors.password ? errors : { form: error.detail ?? error.title };
  }
  return { form: error.detail ?? error.title };
}

/**
 * Sign-in and registration share one form. Registering creates a plain user
 * account (the API ignores any role sent) and then signs in through the
 * same session route as a normal login.
 */
export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [pending, setPending] = useState(false);
  const [navigating, startNavigation] = useTransition();
  // Carry ?next= across to the other form, so switching keeps the way back.
  const next = useSyncExternalStore(noSubscribe, readNext, serverNext);
  const other = mode === "login" ? "/register" : "/login";
  const switchHref = next === "/" ? other : `${other}?next=${encodeURIComponent(next)}`;
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const formErrorRef = useRef<HTMLParagraphElement>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || navigating) return;
    const address = email.trim();
    const found = validate(mode, address, password);
    setErrors(found);
    if (found.email) return emailRef.current?.focus();
    if (found.password) return passwordRef.current?.focus();

    setPending(true);
    try {
      if (mode === "register") await api.register(address, password);
      await signIn(address, password);
      // Next keeps this page alive, hidden, after leaving it. Drop the
      // password now so it is not still in the form if the page is shown
      // again, and let the navigation's own pending state hold the button.
      setPassword("");
      setPending(false);
      startNavigation(() => router.replace(next));
    } catch (error) {
      const described = describe(error, mode, switchHref);
      setErrors(described);
      setPending(false);
      if (described.email) emailRef.current?.focus();
      else if (described.password) passwordRef.current?.focus();
      else formErrorRef.current?.focus();
    }
  };

  const isLogin = mode === "login";
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6" aria-describedby={errors.form ? "auth-form-error" : undefined}>
      <Field
        ref={emailRef}
        label="Email"
        type="email"
        name="email"
        autoComplete="email"
        inputMode="email"
        spellCheck={false}
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={errors.email}
      />
      <Field
        ref={passwordRef}
        label="Password"
        type="password"
        name="password"
        autoComplete={isLogin ? "current-password" : "new-password"}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={errors.password}
        hint={isLogin ? undefined : `At least ${MIN_PASSWORD_BYTES} characters.`}
      />
      {errors.form ? (
        <p
          id="auth-form-error"
          ref={formErrorRef}
          tabIndex={-1}
          role="alert"
          className="flex items-baseline gap-2 rounded-sm bg-raised px-4 py-3 text-small text-fg ring-1 ring-inset ring-line-strong"
        >
          <span className="font-mono text-meta uppercase">Error</span>
          <span>{errors.form}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
        <Button type="submit" size="lg" arrow pending={pending || navigating} pendingLabel={isLogin ? "Signing in" : "Creating account"}>
          {isLogin ? "Sign in" : "Create account"}
        </Button>
        <p className="text-small text-muted">
          {isLogin ? "New here? " : "Have an account? "}
          <Link href={switchHref} className="text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg">
            {isLogin ? "Create an account" : "Sign in"}
          </Link>
        </p>
      </div>
    </form>
  );
}
