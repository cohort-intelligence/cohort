import { z } from 'zod'

export const id = z.string().min(1).max(160)

export const text = z.string().trim().min(1)
