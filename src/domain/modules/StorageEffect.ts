import { type RemeshEvent, type RemeshAction, type RemeshDomainContext, type RemeshExtern } from 'remesh'
import { auditTime, EMPTY, catchError, concatMap, defer, map, Observable, of, retry, switchMap, timer } from 'rxjs'

import type { Storage, StorageValue } from '@/domain/externs/Storage'

export interface Options {
  domain: RemeshDomainContext
  extern: RemeshExtern<Storage>
  key: string
}

const retryDelay = (_error: unknown, attempt: number) => timer(Math.min(30_000, 250 * 2 ** Math.min(attempt - 1, 7)))

export function readStorage<T>(read: () => Promise<T>, delay = retryDelay, count = Infinity) {
  return defer(read).pipe(retry({ delay, count }))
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

  get<T extends StorageValue>(callback: (value: T | null) => RemeshAction, unavailable?: () => RemeshAction) {
    this.domain.effect({
      name: 'FormStorageToStateEffect',
      impl: () => {
        return readStorage(
          () => this.storage.get<T>(this.key),
          (error, attempt) => {
            if (attempt === 1) console.warn('GhostChat is retrying a storage read for ' + this.key, error)
            return retryDelay(error, attempt)
          },
          unavailable ? 3 : Infinity
        ).pipe(
          map(callback),
          catchError((error) => {
            console.warn('GhostChat could not read ' + this.key, error)
            return unavailable ? of(unavailable()) : EMPTY
          })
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
          concatMap((value) =>
            defer(() => this.storage.set(this.key, value)).pipe(
              retry({ count: 3, delay: retryDelay }),
              map(() => null),
              catchError((error) => {
                console.warn('GhostChat could not persist ' + this.key, error)
                return EMPTY
              })
            )
          )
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
          let unwatch: (() => Promise<void>) | undefined
          void this.storage
            .watch(() => observer.next())
            .then((stop) => {
              if (observer.closed) return stop()
              unwatch = stop
            })
            .catch((error) => observer.error(error))
          return () => {
            void unwatch?.().catch((error) => console.warn('GhostChat could not stop storage watch', error))
          }
        }).pipe(
          retry({ delay: retryDelay }),
          auditTime(120),
          switchMap(() =>
            readStorage(() => this.storage.get<T>(this.key), retryDelay, 3).pipe(catchError(() => EMPTY))
          ),
          map(callback)
        )
      }
    })
    return this
  }
}
