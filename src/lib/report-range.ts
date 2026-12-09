import {z} from 'zod';

const optionalDate = z.union([z.literal(''), z.iso.date()]);
export const reportRange = z.object({start:optionalDate,end:optionalDate}).refine(
    ({start,end})=>!start || !end || start <= end,
    {path:['end'],message:'End date must be on or after the start date.'},
);
