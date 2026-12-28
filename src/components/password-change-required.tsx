"use client";
import {useState, useTransition} from "react";
import {mutate} from "@/app/actions";
export default function PasswordChangeRequired({phone}:{phone:string}) {
  const [pending,start]=useTransition(), [error,setError]=useState("");
  return <main className="ms-auth-shell"><section className="ms-auth-card"><h1>Set your password</h1><p>Your clinic code verified your identity. Choose a secure password to continue to your care records.</p><form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);setError("");start(async()=>{const result=await mutate("password",{current:phone,next:String(f.get("next")),confirm:String(f.get("confirm"))});if(result.ok) window.location.reload(); else setError(result.message);});}}><label>New password<input name="next" type="password" minLength={8} required autoComplete="new-password"/></label><label>Confirm password<input name="confirm" type="password" minLength={8} required autoComplete="new-password"/></label>{error&&<p className="form-error">{error}</p>}<button className="button primary full" disabled={pending}>{pending?"Saving…":"Continue"}</button></form></section></main>;
}
