import { connectionSchema, errorMessage, type WorkspaceSnapshot } from '../../shared/contracts'
import { providerDefinition, providerLabel } from '../../shared/provider-runtime'
import {
  MODEL_PROVIDER,
  isNativeAccountProvider,
  modelProviderSchema,
  sameProvider,
  type ModelProvider,
  type DirectModelProvider,
  type NativeModelProviderKind,
} from '../../shared/model-provider'
import { nativeModelConnection, type ModelConnection } from '../../shared/model-connections'
import type { ProviderProfile } from '../../shared/provider-profiles'
import { CONNECTION_STATUS } from '../../shared/runtime-values'
import type { Harness } from '../agents/interfaces/invocation'
import { createModelAccounts, inspectCustomProvider } from '../agents/runtime-factory'
import { ModelAccounts, type ModelAccountAdapter } from '../providers/model-accounts'
import { modelProviderError } from '../providers/model-provider'
import type { ProviderStore } from '../providers/store'

interface WorkspaceModelsHost {
  requireOpen(): void
  hasActiveWork(): boolean
  closing(): boolean
  profiles(): ProviderProfile[]
  reloadProviders(): Promise<void>
  snapshot(): WorkspaceSnapshot
  publish(): void
  track<T>(promise: Promise<T>): Promise<T>
  trackPassiveRead<T>(promise: Promise<T>): Promise<T>
}

export class WorkspaceModels {
  private readonly modelAccounts: ModelAccounts
  private readonly providerConnections = new Map<
    string,
    { provider: DirectModelProvider; connection: ModelConnection }
  >()
  private readonly providerModelVersions = new Map<string, number>()
  private readonly checkingProviderModels = new Map<
    string,
    { controller: AbortController; promise: Promise<WorkspaceSnapshot> }
  >()
  private readonly providerAbort = new AbortController()
  private providerMutation = false
  private connecting: Promise<WorkspaceSnapshot> | null = null
  private checkingModels: Promise<WorkspaceSnapshot> | null = null
  connection: WorkspaceSnapshot['connection'] = {
    status: CONNECTION_STATUS.disconnected,
    authenticated: false,
    error: null,
    models: [],
  }

  constructor(
    private readonly directory: string,
    private readonly harness: Harness,
    private readonly providerStore: ProviderStore,
    private readonly host: WorkspaceModelsHost,
    adapters?: Record<NativeModelProviderKind, ModelAccountAdapter>,
  ) {
    const changed = () => {
      this.connection = connectionSchema.parse(
        nativeModelConnection(this.modelAccounts.snapshot(), MODEL_PROVIDER.copilot),
      )
      this.host.publish()
    }
    this.modelAccounts = adapters
      ? new ModelAccounts(adapters, changed)
      : createModelAccounts(directory, changed)
  }

  get mutating(): boolean {
    return this.providerMutation
  }

  connections(): ModelConnection[] {
    return [
      ...this.modelAccounts.snapshot(),
      ...[...this.providerConnections.values()].flatMap((entry) => {
        if (!entry.connection.profileId) return [entry.connection]
        const profile = this.host
          .profiles()
          .find((profile) => profile.id === entry.connection.profileId)
        return profile && sameProvider(profile.provider, entry.provider)
          ? [{ ...entry.connection, name: profile.name }]
          : []
      }),
    ]
  }

  stop(): Promise<void> {
    this.providerAbort.abort()
    return this.modelAccounts.stop()
  }

  connect(): Promise<WorkspaceSnapshot> {
    this.host.requireOpen()
    if (this.connecting) return this.connecting
    this.connection = { ...this.connection, status: CONNECTION_STATUS.connecting, error: null }
    this.modelAccounts.update(MODEL_PROVIDER.copilot, this.connection, false)
    this.host.publish()
    const promise = this.host.trackPassiveRead(
      (async () => {
        try {
          this.connection = connectionSchema.parse(await this.harness.connect())
        } catch (error) {
          this.connection = {
            status: CONNECTION_STATUS.error,
            authenticated: false,
            error: errorMessage(error),
            models: [],
          }
        }
        this.modelAccounts.update(MODEL_PROVIDER.copilot, this.connection, false)
        this.host.publish()
        return this.host.snapshot()
      })(),
    )
    this.connecting = promise
    void promise.finally(() => {
      this.connecting = null
    })
    return promise
  }

  checkModelConnections(): Promise<WorkspaceSnapshot> {
    this.host.requireOpen()
    if (this.checkingModels) return this.checkingModels
    this.checkingModels = this.host.trackPassiveRead(
      Promise.resolve().then(async () => {
        try {
          await this.modelAccounts.check()
          return this.host.snapshot()
        } finally {
          this.checkingModels = null
        }
      }),
    )
    return this.checkingModels
  }

  listProviderModels(reference: ModelProvider): Promise<WorkspaceSnapshot> {
    this.host.requireOpen()
    if (this.providerMutation)
      throw new Error('Wait for the Provider change before loading models.')
    const provider = modelProviderSchema.parse(reference)
    const definition = providerDefinition(provider, this.host.profiles())
    const key = isNativeAccountProvider(definition)
      ? `native:${definition.type}`
      : `profile:${provider.type === MODEL_PROVIDER.profile ? provider.id : ''}`
    const existing = this.checkingProviderModels.get(key)
    if (existing && !existing.controller.signal.aborted) return existing.promise
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, this.providerAbort.signal])
    const version = this.providerModelVersions.get(key) ?? 0
    const profile =
      provider.type === MODEL_PROVIDER.profile
        ? this.host.profiles().find((entry) => entry.id === provider.id)
        : undefined
    const connection: ModelConnection = {
      id: profile ? `profile:${profile.id}` : key,
      name: profile?.name ?? providerLabel(definition),
      provider: definition.type,
      definition,
      ...(profile ? { profileId: profile.id } : {}),
      status: CONNECTION_STATUS.connecting,
      authenticated: false,
      models: [],
      modelsError: null,
      error: null,
      signingIn: false,
      login: null,
    }
    const native = isNativeAccountProvider(definition)
    if (!native) {
      if (!this.providerConnections.has(key) && this.providerConnections.size >= 1000)
        throw new Error('Too many Provider catalogues are open. Restart cohort to clear them.')
      this.providerConnections.set(key, { provider: definition, connection })
    }
    const promise = this.host.trackPassiveRead(
      Promise.resolve().then(async () => {
        try {
          if (isNativeAccountProvider(definition)) {
            await this.modelAccounts.check(definition.type)
          } else {
            const resolved = await this.providerStore.resolve(provider)
            if (!sameProvider(resolved.provider, definition))
              throw new Error(
                'Provider settings changed while loading models. Refresh the catalogue.',
              )
            const status = await inspectCustomProvider(this.directory, resolved, signal)
            if (signal.aborted || version !== (this.providerModelVersions.get(key) ?? 0))
              throw new Error(
                'Provider settings changed while loading models. Refresh the catalogue.',
              )
            this.providerConnections.set(key, {
              provider: definition,
              connection: { ...connection, ...status },
            })
            this.host.publish()
          }
          return this.host.snapshot()
        } catch (error) {
          if (
            !native &&
            !this.host.closing() &&
            version === (this.providerModelVersions.get(key) ?? 0)
          ) {
            const message = modelProviderError(error)
            this.providerConnections.set(key, {
              provider: definition,
              connection: {
                ...connection,
                status: CONNECTION_STATUS.error,
                error: message,
                modelsError: message,
              },
            })
            this.host.publish()
            return this.host.snapshot()
          }
          throw error
        } finally {
          if (this.checkingProviderModels.get(key)?.controller === controller)
            this.checkingProviderModels.delete(key)
        }
      }),
    )
    this.checkingProviderModels.set(key, { controller, promise })
    if (!native) this.host.publish()
    return promise
  }

  invalidateProviderModels(id: string): void {
    const key = `profile:${id}`
    this.providerModelVersions.set(key, (this.providerModelVersions.get(key) ?? 0) + 1)
    this.checkingProviderModels.get(key)?.controller.abort()
    this.providerConnections.delete(key)
  }

  startModelLogin(
    provider: NativeModelProviderKind,
    openUrl: (url: string) => Promise<void>,
  ): WorkspaceSnapshot {
    this.host.requireOpen()
    if (this.host.hasActiveWork())
      throw new Error('Stop active Agent work before signing in to a model provider.')
    this.modelAccounts.startLogin(provider, openUrl)
    return this.host.snapshot()
  }

  cancelModelLogin(provider: NativeModelProviderKind): Promise<WorkspaceSnapshot> {
    this.host.requireOpen()
    return this.host.track(
      this.modelAccounts.cancelLogin(provider).then(() => this.host.snapshot()),
    )
  }

  signOutModel(provider: NativeModelProviderKind): Promise<WorkspaceSnapshot> {
    this.host.requireOpen()
    if (this.host.hasActiveWork())
      throw new Error('Stop active Agent work before signing out of a model provider.')
    return this.host.track(
      this.changeProviders(async () => {
        // Drain any earlier Copilot status update before clearing the runtime and account.
        if (provider === MODEL_PROVIDER.copilot) await this.connecting
        await this.harness.resetAccount(provider)
        await this.modelAccounts.logout(provider)
        return this.host.snapshot()
      }),
    )
  }

  async changeProviders<T>(change: () => Promise<T>): Promise<T> {
    this.host.requireOpen()
    if (this.providerMutation) throw new Error('Wait for the current Provider change to finish.')
    if (this.host.hasActiveWork())
      throw new Error(
        'Stop active Agent work and wait for pending workspace changes before changing Providers.',
      )
    this.providerMutation = true
    try {
      const result = await change()
      await this.host.reloadProviders()
      this.host.publish()
      return result
    } finally {
      this.providerMutation = false
    }
  }
}
