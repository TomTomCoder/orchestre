/**
 * `test` du kit avec un délai large par défaut. Chaque test charge le mod et enchaîne des dizaines d'appels `$`
 * vers l'hôte : sur une machine chargée (plusieurs sessions Claude, builds) le temps réel dépasse vite les
 * 5000 ms du kit alors que rien n'est faux. Les tests restent déterministes (horloge et stockage simulés) ;
 * seul le délai d'abandon est relevé.
 */
import { test as kitTest } from 'claude-code/testing'
import type { TestBody, TestRest } from 'claude-code/testing'

export const TEST_TIMEOUT_MS = 60_000

export const test = (name: string, ...rest: TestRest): void => {
  const [first, second] = rest
  if (typeof first === 'function') kitTest(name, { timeoutMs: TEST_TIMEOUT_MS }, first)
  else kitTest(name, { timeoutMs: TEST_TIMEOUT_MS, ...first }, second as TestBody)
}
