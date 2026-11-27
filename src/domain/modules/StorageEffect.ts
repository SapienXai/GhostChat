import { type RemeshEvent, type RemeshAction, type RemeshDomainContext, type RemeshExtern } from 'remesh'
import { auditTime, catchError, concatMap, from, map, Observable, of, switchMap } from 'rxjs'

import type { Storage, StorageValue } from '@/domain/externs/Storage'

export interface Options {
  domain: RemeshDomainContext
  extern: RemeshExtern<Storage>
  key: string
}

export default class StorageEffect {
  domain: RemeshDomainContext
  key: string
  storage: Storage

  constructor(options: Options) {
    this.domain = options.domain
    this.key = options.key
    this.storage = options.domain.getExtern(options.extern)
  }

  get<T extends StorageValue>(callback: (value: T | null) => RemeshAction) {
    this.domain.effect({
      name: 'FormStorageToStateEffect',
      impl: () => {
        return from(this.storage.get<T>(this.key)).pipe(
          catchError(() => of(null)),
          map((value) => callback(value))
        )
      }
    })
    return this
  }

  set<T extends StorageValue, U extends RemeshEvent<any, T>>(event: U) {
    this.domain.effect({
      name: 'FormStateToStorageEffect',
      impl: ({ fromEvent }) => {
        return fromEvent(event).pipe(
          concatMap(async (value) => {
            try {
              await this.storage.set(this.key, value)
            } catch (error) {
              console.warn('GhostChat could not persist ' + this.key, error)
            }
            return null
          })
        )
      }
    })
    return this
  }

  watch<T extends StorageValue>(callback: (value: T | null) => RemeshAction) {
    this.domain.effect({
      name: 'WatchStorageToStateEffect',
      impl: () => {
        return new Observable<void>((observer) => {
          const unwatchPromise = this.storage.watch(() => observer.next())
          return () => unwatchPromise.then((unwatch) => unwatch())
        }).pipe(
          auditTime(120),
          switchMap(() => from(this.storage.get<T | null>(this.key)).pipe(catchError(() => of(null)))),
          map(callback)
        )
      }
    })
    return this
  }
}
