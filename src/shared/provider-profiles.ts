import { z } from 'zod'
import {
  customModelProviderSchema,
  providerEnvironmentNameSchema,
  providerProfileIdSchema,
} from './model-provider'

const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\u0000-\u001f\u007f]+$/)
export const providerSecretValueSchema = z
  .string()
  .max(28_000)
  .regex(/^[^\u0000]*$/)
const environmentUpdateSchema = z
  .object({ name: providerEnvironmentNameSchema, value: providerSecretValueSchema.nullable() })
  .strict()

export const providerProfileSchema = z
  .object({
    id: providerProfileIdSchema,
    name: nameSchema,
    provider: customModelProviderSchema,
    environmentNames: z.array(providerEnvironmentNameSchema),
  })
  .strict()

export const providerProfileInputSchema = z
  .object({
    id: providerProfileIdSchema.optional(),
    name: nameSchema,
    provider: customModelProviderSchema,
    environment: z.array(environmentUpdateSchema).default([]),
  })
  .strict()
  .refine(
    (input) =>
      new Set(input.environment.map(({ name }) => name.toUpperCase())).size ===
      input.environment.length,
    'Environment variable names must be unique, ignoring case.',
  )

export type ProviderProfile = z.infer<typeof providerProfileSchema>
export type ProviderProfileInput = z.infer<typeof providerProfileInputSchema>
