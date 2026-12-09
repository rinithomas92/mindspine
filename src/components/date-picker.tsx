"use client";
import {useState, useRef, useEffect, useLayoutEffect, type InputHTMLAttributes, type ChangeEvent} from 'react';
import {CalendarDays, ChevronLeft, ChevronRight} from 'lucide-react';
import styles from './date-picker.module.css';
export const calendarClassName = styles.calendar;

export function CalendarPicker({value, onSelect, min, max, allowed}: {value:string; onSelect:(value:string)=>void; min?:string; max?:string; allowed?:(value:string)=>boolean}) {
  const [month,setMonth]=useState(()=>(value || min || new Date().toLocaleDateString('en-CA')).slice(0,7));
  const first=new Date(month+'-01T12:00:00');
  const count=new Date(first.getFullYear(),first.getMonth()+1,0).getDate();
  const move=(delta:number)=>{const d=new Date(first);d.setMonth(d.getMonth()+delta);setMonth(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`);};
  return <div className={styles.calendar}>
    <div className="mini-calendar-heading"><h3 aria-live="polite">{first.toLocaleDateString('en-IN',{month:'long',year:'numeric'})}</h3><span className={styles.navigation}><button type="button" aria-label="Previous month" disabled={!!min && month<=min.slice(0,7)} onClick={()=>move(-1)}><ChevronLeft size={17}/></button><button type="button" aria-label="Next month" disabled={!!max && month>=max.slice(0,7)} onClick={()=>move(1)}><ChevronRight size={17}/></button></span></div>
    <div className="mini-calendar" role="group" aria-label="Choose date">
      {['S','M','T','W','T','F','S'].map((day,i)=><span className="weekday" key={'w'+i}>{day}</span>)}
      {Array.from({length:first.getDay()},(_,i)=><span key={'b'+i}/>)}
      {Array.from({length:count},(_,i)=>{const key=month+'-'+String(i+1).padStart(2,'0');const disabled=!!((min && key<min)||(max && key>max)||(allowed && !allowed(key)));return <button type="button" key={key} className={`calendar-day ${key===value?'today':''}`} aria-label={new Date(key+'T12:00:00').toLocaleDateString('en-IN',{dateStyle:'full'})} aria-pressed={key===value} disabled={disabled} onClick={()=>onSelect(key)}>{i+1}</button>;})}
    </div>
  </div>;
}

export default function DatePicker(props:InputHTMLAttributes<HTMLInputElement>) {
  const [open,setOpen]=useState(false),[local,setLocal]=useState(String(props.defaultValue || ''));
  const ref=useRef<HTMLDivElement>(null), input=useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const dismiss = () => { setOpen(false); input.current?.focus({preventScroll:true}); };
  useLayoutEffect(() => {
    if (!open || !popup.current || !input.current) return;
    const panel = popup.current;
    panel.showPopover();
    const position = () => {
      const trigger = input.current!.getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      panel.style.left = Math.max(8,Math.min(trigger.left,window.innerWidth-box.width-8))+'px';
      panel.style.top = Math.max(8,Math.min(trigger.bottom+4,window.innerHeight-box.height-8))+'px';
    };
    position();
    const selected = panel.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:enabled')
      ?? panel.querySelector<HTMLButtonElement>('.mini-calendar button:enabled');
    selected?.focus({preventScroll:true});
    window.addEventListener('resize',position);
    document.addEventListener('scroll',position,true);
    return () => { window.removeEventListener('resize',position); document.removeEventListener('scroll',position,true); };
  },[open]);
  const value=props.value===undefined?local:String(props.value);
  useEffect(()=>{const close=(e:PointerEvent)=>{if(!ref.current?.contains(e.target as Node))setOpen(false);};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[]);
  useEffect(()=>{const reset=()=>setLocal(String(props.defaultValue || ''));const form=input.current?.form;form?.addEventListener('reset',reset);return()=>form?.removeEventListener('reset',reset);},[props.defaultValue]);
  const select=(next:string)=>{setLocal(next);if(input.current){input.current.value=next;props.onChange?.({target:input.current,currentTarget:input.current} as ChangeEvent<HTMLInputElement>);}dismiss();};
  return <div className={styles.field} ref={ref} onKeyDown={e=>{if(open && e.key==='Escape'){e.preventDefault();e.stopPropagation();dismiss();}}}>
    <input {...props} ref={input} data-date-picker="" data-date-min={props.min} data-date-max={props.max} data-date-required={props.required || undefined} type="text" value={value} readOnly onClick={()=>!props.disabled && !props.readOnly && setOpen(v=>!v)} onKeyDown={e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();if(!props.readOnly)setOpen(v=>!v);}}} aria-haspopup="dialog" aria-expanded={open} placeholder={props.placeholder || 'YYYY-MM-DD'}/>
    <CalendarDays size={16} className={styles.icon}/>
    {open && <div ref={popup} popover="auto" role="dialog" aria-label="Date picker" className={styles.popup} onToggle={event=>{if(event.newState==='closed')setOpen(false);}}><CalendarPicker value={value} min={props.min as string} max={props.max as string} onSelect={select}/>{!props.required && <button type="button" className="text-button" onClick={()=>select('')}>Clear date</button>}</div>}
  </div>;
}
