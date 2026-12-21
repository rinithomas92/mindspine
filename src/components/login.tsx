"use client";
import {useFieldValidation} from './use-field-validation';
import {collectFieldErrors} from '@/lib/field-errors';

import Image from "next/image";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  ShieldCheck,
  HeartPulse,
  Eye,
  EyeOff,
  Mail,
  LockKeyhole,
  UserRound,
  LoaderCircle,
  CircleHelp,
  AlertCircle,
  Brain,
  Stethoscope,
  Settings2,
  ClipboardList,
  FileText,
  SlidersHorizontal,
  MessageCircle,
  BarChart3,
  MonitorPlay,
  Camera,
  type LucideIcon,
} from "lucide-react";
import { authenticate, claimClinicAccess } from "@/app/actions";
import { authInput } from "@/lib/auth-input";
import Brand from "./brand";

type Workspace = "patient" | "psychologist" | "physiotherapist" | "admin";

const portals = [
  { id: "patient", label: "Patient", icon: UserRound },
  { id: "psychologist", label: "Psychologist", icon: Brain },
  { id: "physiotherapist", label: "Physiotherapist", icon: Stethoscope },
  { id: "admin", label: "Administrator", icon: Settings2 },
] as const satisfies readonly { id: Workspace; label: string; icon: LucideIcon }[];

const workspaceConfig = {
  patient: {
    signInTitle: "Patient Sign In",
    signInDescription: "Manage your care and stay connected with your care team.",
    eyebrow: "PATIENT CARE",
    title: "Connected care,\nmade calmer.",
    description: "One thoughtful workspace for patients,\npractitioners and care teams.",
    background: "/images/login/patient.webp",
    objectPosition: "55% center",
    features: [
      { label: "Coordination", icon: ClipboardList },
      { label: "Records", icon: FileText },
      { label: "Workflow", icon: SlidersHorizontal },
    ],
  },
  psychologist: {
    signInTitle: "Psychologist Sign In",
    signInDescription: "Sign in to continue supporting your clients and managing their care.",
    eyebrow: "PSYCHOLOGICAL CARE",
    title: "A calmer space\nfor connected care.",
    description: "Support your clients through\nmeaningful conversations,\ncontinuity, and coordinated care.",
    background: "/images/login/psychologist.webp",
    objectPosition: "34% center",
    features: [
      { label: "Meaningful\nconversations", icon: MessageCircle },
      { label: "Records", icon: FileText },
      { label: "Continuity of care", icon: Settings2 },
    ],
  },
  physiotherapist: {
    signInTitle: "Physiotherapist Sign In",
    signInDescription: "Sign in to continue managing patient care and recovery.",
    eyebrow: "PHYSIOTHERAPY",
    title: "Support that\nmoves with you.",
    description: "Deliver guided care, track recovery,\nand help patients make meaningful\nprogress.",
    background: "/images/login/physiotherapist.webp",
    objectPosition: "60% center",
    features: [
      { label: "Guided care", icon: MessageCircle },
      { label: "Progress tracking", icon: BarChart3 },
      { label: "Better outcomes", icon: Settings2 },
    ],
  },
  admin: {
    signInTitle: "Administrator Sign In",
    signInDescription: "Use the email and password assigned to your clinic account.",
    eyebrow: "CLINIC OPERATIONS",
    title: "Care, organized\nbeautifully.",
    description: "Manage records, clinic workflows,\nand keep care teams aligned.",
    background: "/images/login/administrator.webp",
    objectPosition: "46% center",
    features: [
      { label: "Coordination", icon: ClipboardList },
      { label: "Records", icon: FileText },
      { label: "Workflow", icon: Settings2 },
    ],
  },
} as const;

export default function Login({ clinical, demo }: { clinical: boolean; demo?: { email: string; password: string } }) {
  const [portal, setPortal] = useState<Workspace>("patient");
  const portalLabel = portals.find((p) => p.id === portal)?.label ?? "Patient";
  const [code, setCode] = useState("");
  const staffPortal = portal !== "patient";
  const [register, setRegister] = useState(false);
  const [codeMode, setCodeMode] = useState(false);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [profilePicture, setProfilePicture] = useState<string | null>(null);
  const [profileFile, setProfileFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [help, setHelp] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const validation = useFieldValidation();
  const workspace = workspaceConfig[portal];

  function submit() {
    setError("");
    if ((clinical && register) || codeMode) {
      start(async () => {
        try {
          const result = await claimClinicAccess({ email, password, code });
          if (result.ok) router.refresh();
          else if (result.fieldErrors) validation.show(result.fieldErrors);
          else setError(result.message);
        } catch {
          setError("We couldn’t connect. Please try again.");
        }
      });
      return;
    }
    const input = authInput.safeParse({ email, password, name, register, portal });
    if (!input.success) {
      const fields = collectFieldErrors(input.error.issues);
      validation.show(fields);
      if (!Object.keys(fields).length) setError(input.error.issues[0]?.message || "Check your details.");
      return;
    }
    start(async () => {
      try {
        const result = await authenticate(input.data);
        if (result.ok) {
          if (profileFile) {
            const form = new FormData();
            form.set("file", profileFile);
            await fetch("/api/avatar", { method: "POST", body: form }).catch(() => {});
          }
          router.refresh();
        }
        else if (result.fieldErrors) validation.show(result.fieldErrors);
        else { validation.show({}); setError(result.message); }
      } catch {
        setError("We couldn’t connect. Please check your connection and try again.");
      }
    });
  }

  function switchMode() {
    setPortal("patient");
    setRegister(!register);
    setCodeMode(false);
    setCode("");
    setError("");
    setPassword("");
    setVisible(false);
    setHelp(false);
  }
  function useClinicCode() {
    setPortal("patient"); setRegister(false); setCodeMode(true); setCode(""); setPassword(""); setError("");
  }

  function selectPortal(id: Workspace) {
    setPortal(id);
    setError("");
    setPassword("");
    setVisible(false);
    setHelp(false);
  }

  function fillDemo() {
    if (!demo) return;
    setPortal("physiotherapist");
    setEmail(demo.email);
    setPassword(demo.password);
    setVisible(false);
    setError("");
    setHelp(false);
  }

  return (
    <main className={register ? "ms-login ms-register" : "ms-login"}>
      <section className="ms-story" aria-label={`${portalLabel} workspace welcome`}>
        <Image
          key={workspace.background}
          src={workspace.background}
          alt=""
          fill
          priority
          sizes="(max-width: 760px) 100vw, 50vw"
          style={{ objectFit: "cover", objectPosition: workspace.objectPosition }}
          className="ms-story-image"
        />
        <div className="ms-story-wash" aria-hidden="true" />
        <svg className="ms-story-curves" viewBox="0 0 620 760" aria-hidden="true">
          <path d="M530 0C420 145 442 261 564 362c92 76 64 234-120 398" />
          <path d="M617 88C490 190 490 305 617 426" />
        </svg>
        <div className="ms-story-inner">
          <Brand />
          <div className="ms-story-content">
            <p className="ms-story-eyebrow">{workspace.eyebrow}</p>
            <h1>{workspace.title.split("\n").map((line) => <span key={line}>{line}</span>)}</h1>
            <p className="ms-story-intro">{workspace.description}</p>
            <div className="ms-story-features" aria-label={`${portalLabel} workspace highlights`}>
              {workspace.features.map(({ label, icon: Icon }) => (
                <span key={label}>
                  <Icon size={23} strokeWidth={1.8} />
                  <small>{label}</small>
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="ms-access" aria-labelledby="sign-in-title">
        <div className="ms-access-top">
          {register || codeMode ? (
            <button type="button" className="ms-back-signin" onClick={codeMode ? () => setCodeMode(false) : switchMode} disabled={pending}><ArrowRight size={17} /> Back to Sign In</button>
          ) : (
            <span><ShieldCheck size={15} /> Your Personal Care Workspace</span>
          )}
        </div>
        <div className="ms-form-shell">
          <div className="ms-welcome-icon"><HeartPulse size={25} strokeWidth={1.7} /></div>
          <p className="ms-form-eyebrow">{register || codeMode ? "LET’S GET YOU STARTED" : "WELCOME BACK"}</p>
          <h2 id="sign-in-title">{codeMode ? "Verify clinic access" : register ? (clinical ? "Set up or recover access" : "Your Care Starts Here.") : workspace.signInTitle}</h2>
          <p className="ms-form-intro">{codeMode ? "Enter the single-use code given to you after clinic identity verification. You’ll set a new password before viewing your records." : register ? (clinical ? "Enter the code given to you by your clinic and choose your own password." : "Create a patient account. Already registered? Use your existing password, and we’ll sign you in.") : workspace.signInDescription}</p>

          {!register && !codeMode && (
            <fieldset className="login-portals" disabled={pending} role="radiogroup" aria-label="Choose Your Workspace">
              <legend>Choose Your Workspace</legend>
              <div>
                {portals.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={portal === id}
                    onClick={() => selectPortal(id)}
                  >
                    <Icon size={18} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          <form ref={validation.form} noValidate onSubmit={(event) => { event.preventDefault(); if(!pending) submit(); }} className="ms-auth-form" aria-busy={pending}>
            <fieldset disabled={pending}>
              {register && !clinical && (
                <>
                  <div className="ms-profile-picture">
                    <label className="ms-profile-picture-control" htmlFor="auth-profile-picture">
                      {profilePicture ? <img src={profilePicture} alt="Selected profile preview" /> : <span className="ms-profile-picture-placeholder"><UserRound size={26} /></span>}
                      <span className="ms-profile-picture-edit" aria-hidden="true"><Camera size={14} /></span>
                    </label>
                    <input id="auth-profile-picture" name="profilePicture" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) { setProfilePicture(URL.createObjectURL(file)); setProfileFile(file); }
                    }} />
                    <div>
                      <strong>Profile picture</strong>
                      <small>Optional - JPG, PNG or WEBP</small>
                    </div>
                  </div>
                  <div className="ms-field">
                    <label htmlFor="auth-name">Full Name</label>
                    <div className="ms-input-wrap"><UserRound size={18} /><input {...validation.props('name')} id="auth-name" name="name" autoComplete="name" placeholder="Your full name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></div>
                {validation.error('name')}
                  </div>
                </>
              )}
              <div className="ms-field">
                <label htmlFor="auth-email">{register && !clinical ? "Email Address" : "Email or phone number"}</label>
                <div className="ms-input-wrap"><Mail size={18} /><input {...validation.props('email')} id="auth-email" name="email" type={register && !clinical ? "email" : "text"} autoComplete="username" placeholder="you@example.com" required maxLength={200} value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }} /></div>
                {validation.error('email')}
              </div>
              {(clinical && register || codeMode) && <div className="ms-field">
                <label htmlFor="auth-code">Clinic access code</label>
                <div className="ms-input-wrap"><ShieldCheck size={18}/><input {...validation.props("code")} id="auth-code" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} required maxLength={32}/></div>
                {validation.error("code")}
              </div>}
              {!codeMode && <div className="ms-field">
                <div className="ms-label-row"><label htmlFor="auth-password">Password</label>{!register && <button type="button" className="ms-text-button" aria-expanded={help} aria-controls="account-help" onClick={() => setHelp(!help)}>Need Help Signing In?</button>}</div>
                <div className="ms-input-wrap"><LockKeyhole size={18} /><input {...validation.props('password')} id="auth-password" name="password" type={visible ? "text" : "password"} autoComplete={register ? "new-password" : "current-password"} placeholder={register ? "Create a password" : "Enter your password"} required minLength={register ? 8 : 1} maxLength={128} value={password} onChange={(e) => { setPassword(e.target.value); setError(""); }} onKeyUp={(e) => setCapsLock(e.getModifierState("CapsLock"))} onBlur={() => setCapsLock(false)} aria-describedby={validation.props('password')['aria-describedby'] ?? (register ? 'password-guidance' : undefined)} /><button type="button" className="ms-password-toggle" aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</button></div>
                {validation.error('password')}
                {register && <p className="ms-field-hint" id="password-guidance">{clinical ? "Use at least 12 characters." : "Use at least 8 characters, including letters and numbers."}</p>}
                {capsLock && <p className="ms-field-hint" role="status">Caps Lock is on.</p>}
              </div>}
              {help && <div className="ms-help-box" id="account-help"><CircleHelp size={18} /><p>Forgot your password? Contact your clinic administrator for help. Use the email or phone number registered with your clinic.</p></div>}
              {error && <div className="ms-auth-error" role="alert"><AlertCircle size={18} /><div><span>{error}</span></div></div>}
              <button className="ms-sign-in" disabled={pending}>{pending ? <><LoaderCircle size={18} className="ms-spinner" />{codeMode ? "Verifying…" : register ? (clinical ? "Setting up access…" : "Creating your account…") : "Signing you in…"}</> : <>{codeMode ? "Verify Code" : register ? (clinical ? "Set Password and Sign In" : "Create Account") : "Sign In"}<ArrowRight size={18} /></>}</button>
            </fieldset>
          </form>

          {!register && !codeMode && demo && (
            <button type="button" className="physio-demo-access" disabled={pending} onClick={fillDemo}>
              <MonitorPlay size={20} className="demo-card-icon" aria-hidden="true" />
              <span className="demo-card-copy">
                <span className="demo-card-title">Try Physiotherapist Demo <ArrowRight size={16} aria-hidden="true" /></span>
                <span className="demo-card-description">Fills the demo credentials. Select Sign In to continue.</span>
              </span>
            </button>
          )}

          {register && <div className="ms-register-divider"><span />OR<span /></div>}
          {clinical ? (
            <p className="ms-switch">{register ? "Already have access?" : "Have a clinic access code?"} <button type="button" onClick={switchMode} disabled={pending}>{register ? "Sign In" : "Use a Clinic Code"}<ArrowRight size={13}/></button></p>
          ) : codeMode ? null : staffPortal ? (
            <p className="ms-switch">Need a staff account? Ask your clinic administrator to add you<br />with the correct specialty.</p>
          ) : (
            <p className="ms-switch">{register ? "Already part of MindSpine?" : "New to MindSpine?"} <button type="button" onClick={switchMode} disabled={pending}>{register ? "Sign In" : "Create an Account"}<ArrowRight size={13} /></button></p>
          )}
          {!clinical && !register && !codeMode && !staffPortal && <p className="ms-switch">Have a clinic access code? <button type="button" onClick={useClinicCode} disabled={pending}>Use a Clinic Code<ArrowRight size={13}/></button></p>}
        </div>
        <footer className="ms-access-footer"><ShieldCheck size={14} /> Care for your well-being. Respect for your privacy.</footer>
      </section>
    </main>
  );
}
