"use client";
import {useState} from 'react';
import {phoneCountries, nationalPhoneDigits} from '@/lib/phone';

export default function PatientPhone({inputProps,onValueChange}: {inputProps?: Pick<React.InputHTMLAttributes<HTMLInputElement>, 'aria-invalid' | 'aria-describedby' | 'onChange'>;onValueChange?:(phone:string)=>void} = {}) {
  const [code, setCode] = useState('+91');
  const [digits, setDigits] = useState('');
  const country = phoneCountries.find(c => c.code === code)!;
  return <div style={{display:'flex', gap:8, minWidth:0, alignItems:'center', marginTop:9}}>
    <div style={{position:'relative', width:92, flexShrink:0}}>
      <select aria-label="Phone country code" value={code} style={{width:'100%', height:48, marginTop:0, color:'transparent'}} onChange={e => {setCode(e.target.value); setDigits(''); onValueChange?.(e.target.value);}}>
        {phoneCountries.map(c => <option key={c.code} value={c.code} style={{color:'#21394e'}}>{c.name} ({c.code})</option>)}
      </select>
      <span aria-hidden="true" style={{position:'absolute', inset:0, display:'flex', alignItems:'center', paddingLeft:14, pointerEvents:'none', color:'#21394e'}}>{code}</span>
    </div>
    <input {...inputProps} data-validation-field="phone" aria-label="Phone number" type="tel" inputMode="numeric" autoComplete="tel-national" required value={digits} style={{minWidth:0, flex:1, height:48, marginTop:0}} placeholder={`${country.lengths[0]} digits`} pattern={`[0-9]{${country.lengths[0]}}`} maxLength={country.lengths[0]} onChange={e => {setDigits(nationalPhoneDigits(e.target.value, code)); onValueChange?.(code+nationalPhoneDigits(e.target.value,code)); inputProps?.onChange?.(e);}} onPaste={e => {e.preventDefault(); setDigits(nationalPhoneDigits(e.clipboardData.getData('text'), code)); onValueChange?.(code+nationalPhoneDigits(e.clipboardData.getData('text'),code));}}/>
    <input type="hidden" name="phone" value={code + digits}/>
  </div>;
}
