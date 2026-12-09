"use client";
import {useId, useLayoutEffect, useRef, useState} from 'react';
import type {FieldErrors} from '@/lib/field-errors';

export function useFieldValidation(enabled = true) {
    const id = useId();
    const form = useRef<HTMLFormElement>(null);
    const [errors, setErrors] = useState<FieldErrors>({});
    const focusOnFailure = useRef(false);
    useLayoutEffect(() => {
        if (!enabled) {
            focusOnFailure.current = false;
            setErrors({});
        }
    }, [enabled]);
    useLayoutEffect(() => {
        if (!focusOnFailure.current) return;
        const first = Array.from(form.current?.querySelectorAll<HTMLElement>('[aria-invalid="true"]') ?? [])
            .find(control => {
                if (control.matches(':disabled')) return false;
                for (let parent = control.parentElement; parent && parent !== form.current; parent = parent.parentElement) {
                    if (parent instanceof HTMLDetailsElement) parent.open = true;
                }
                return !!control.getClientRects().length;
            });
        if (!first && Object.keys(errors).length) return;
        focusOnFailure.current = false;
        first?.focus({preventScroll:true});
        first?.scrollIntoView({block:'center', inline:'nearest'});
    });
    return {
        form,
        nativeErrors() {
            const result: FieldErrors = {};
            for (const control of Array.from(form.current?.elements ?? [])) {
                if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) continue;
                const field = control.dataset.validationField || control.name;
                if (field && control.dataset.datePicker !== undefined && !control.disabled) {
                    const {dateMin, dateMax, dateRequired} = control.dataset;
                    if (!control.value && dateRequired) result[field] = 'Choose a date.';
                    else if (control.value && ((dateMin && control.value < dateMin) || (dateMax && control.value > dateMax))) result[field] = 'Choose a date within the allowed range.';
                }
                if (field && control.willValidate && !control.validity.valid) result[field] = control.validationMessage;
            }
            return result;
        },
        show(next: FieldErrors) {
            focusOnFailure.current = true;
            setErrors(next);
        },
        clear(field: string) {
            setErrors(current => {
                if (!Object.hasOwn(current, field)) return current;
                const next = {...current};
                delete next[field];
                return next;
            });
        },
        props(field: string) {
            return {'aria-invalid': errors[field] ? true : undefined, 'aria-describedby': errors[field] ? id + field : undefined};
        },
        error(field: string) {
            return errors[field] && <small id={id + field} className="form-error">{errors[field]}</small>;
        },
    };
}
