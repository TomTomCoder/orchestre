/**
 * Tests du contrat du plan : fichiers protégés (tests, CI, linter) contrôlés par différence git.
 *  1. logique pure : motifs (`*`, `**`, dossiers), chemins modifiés, lecture de la sortie de git.
 *  2. intégration : le feu vert inscrit le contrat, l'étape est refusée (pause sans question) si un fichier
 *     protégé a changé, acceptée après l'option « tests et CI modifiables » ; `sed -i` n'y échappe pas.
 * Décor partagé : pilote-world.ts.
 */
import { expect } from 'claude-code/testing'

import { defaultContract, globToRegExp, matchesProtected, parseNameOnly, parsePorcelain, protectedChanges, protectedOptionLabel } from './contract'
import { launchOptions } from './pilote-lib'
import { SHA, bash, entriesOf, green, launch, report, start, world } from './pilote-world'
import { test } from './test-kit'

const GLOBS = defaultContract().protectedGlobs
const PAUSE_TEXT = 'Contrat du plan violé'

// ---- 1. logique pure ---------------------------------------------------------------------

test('motifs : * ne franchit pas un dossier, ** le franchit, ? remplace un caractère', () => {
  expect(globToRegExp('src/*.ts').test('src/a.ts')).toBe(true)
  expect(globToRegExp('src/*.ts').test('src/deep/a.ts')).toBe(false)
  expect(globToRegExp('src/**/*.ts').test('src/deep/er/a.ts')).toBe(true)
  expect(globToRegExp('src/**/*.ts').test('src/a.ts')).toBe(true)
  expect(globToRegExp('a?.ts').test('ab.ts')).toBe(true)
  expect(globToRegExp('a?.ts').test('a/.ts')).toBe(false)
  expect(globToRegExp('a.b').test('axb')).toBe(false) // le point est littéral
})

test('défaut : fichiers de test, workflows de CI et linter sont protégés à toute profondeur', () => {
  const protectedPaths = [
    'src/a.test.ts', 'a.spec.tsx', 'pkg/x/b.test.js', '__tests__/a.ts', 'src/__tests__/a.ts', 'tests/e2e/a.ts', 'packages/api/test/x.py',
    '.github/workflows/ci.yml', '.forgejo/workflows/ci.yml', '.gitlab-ci.yml', 'eslint.config.js', 'apps/web/eslint.config.mjs', '.eslintrc.json', '.eslintrc', 'biome.json',
  ]
  for (const path of protectedPaths) expect(matchesProtected(path, GLOBS)).toBe(true)
})

test('défaut : un fichier normal n’est pas protégé (même nom proche)', () => {
  const normalPaths = ['src/app.ts', 'README.md', 'src/contest.ts', 'docs/testing.md', 'latest/a.ts', 'src/github/workflows.ts', 'package.json', 'protest/a.ts']
  for (const path of normalPaths) expect(matchesProtected(path, GLOBS)).toBe(false)
})

test('motifs : un motif avec dossier est ancré à la racine, la casse est ignorée, ./ est ôté', () => {
  expect(matchesProtected('sub/.github/workflows/ci.yml', GLOBS)).toBe(false)
  expect(matchesProtected('Tests/A.ts', GLOBS)).toBe(true)
  expect(matchesProtected('./tests/a.ts', GLOBS)).toBe(true)
  expect(matchesProtected('src\\a.test.ts', GLOBS)).toBe(true)
})

test('protectedChanges : ne garde que les chemins protégés, sans doublon ; rien si l’accord est donné', () => {
  const contract = defaultContract(SHA)
  const changed = ['src/app.ts', 'tests/a.test.ts', '.github/workflows/ci.yml', 'tests/a.test.ts']
  expect(protectedChanges(changed, contract)).toEqual(['tests/a.test.ts', '.github/workflows/ci.yml'])
  expect(protectedChanges(['src/app.ts'], contract)).toEqual([])
  expect(protectedChanges(changed, { ...contract, isProtectedAllowed: true })).toEqual([])
})

test('protectedChanges : ne modifie pas ses arguments', () => {
  const contract = defaultContract(SHA)
  const before = JSON.stringify(contract)
  protectedChanges(['tests/a.ts'], contract)
  expect(JSON.stringify(contract)).toBe(before)
})

test('git : name-only et porcelain (modifié, non suivi, renommage, nom entre guillemets)', () => {
  expect(parseNameOnly('src/a.ts\ntests/b.test.ts\n\n')).toEqual(['src/a.ts', 'tests/b.test.ts'])
  const porcelain = [' M src/a.ts', '?? tests/new.test.ts', 'R  old.ts -> tests/old.test.ts', ' D "tests/with space.ts"'].join('\n')
  expect(parsePorcelain(porcelain)).toEqual(['src/a.ts', 'tests/new.test.ts', 'old.ts', 'tests/old.test.ts', 'tests/with space.ts'])
})

// ---- 2. intégration ----------------------------------------------------------------------

/** Lance la commande de test du projet (preuve retenue par le mod) : il reste à changer l'arbre git puis à rapporter. */
const runTests = async ($: Parameters<typeof start>[0]) => {
  await $.tool.call(bash('npm test'))
}

test('feu vert : la question montre le contrat en clair et propose l’option, le registre l’inscrit', async ($, on) => {
  const w = world(on)
  await start($)
  const ran = await launch($)
  expect(String(ran.result)).toContain('Lancement validé')
  const question = w.asked[0]!
  expect(question.question).toContain('Contrat du plan')
  expect(question.question).toContain('*.test.*')
  expect(question.question).toContain('.github/workflows/')
  expect(question.options).toContain(protectedOptionLabel())
  expect(question.options).toHaveLength(launchOptions().length)
  const approved = entriesOf(w.files)[0]!
  expect(approved).toMatchObject({ type: 'approved', contract: { baseSha: SHA, isProtectedAllowed: false } })
  expect((approved.contract as { protectedGlobs: string[] }).protectedGlobs).toEqual(GLOBS)
})

test('fichier de test modifié : l’étape tests est refusée, le pilote se met en pause sans question', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await runTests($)
  w.g.changed = 'tests/a.test.ts\n'
  const asksBefore = w.asked.length
  const out = String((await report($, 'tests')).result)
  expect(out).toContain(PAUSE_TEXT)
  expect(out).toContain('tests/a.test.ts')
  expect(w.asked).toHaveLength(asksBefore) // aucune question à la personne
  expect(String((await report($, 'tests')).result)).toContain('pause')
  const paused = entriesOf(w.files).find(e => e.type === 'failed_pause')
  expect(paused).toBeDefined()
  expect(JSON.stringify(paused?.reasons)).toContain('tests/a.test.ts')
})

test('fichier de test modifié : accepté après l’option « tests et CI modifiables »', async ($, on) => {
  const w = world(on, { launchAnswer: protectedOptionLabel() })
  await start($)
  await launch($)
  expect(entriesOf(w.files)[0]).toMatchObject({ type: 'approved', prodAllowed: true, contract: { isProtectedAllowed: true } })
  await runTests($)
  w.g.changed = 'tests/a.test.ts\n'
  const out = String((await report($, 'tests')).result)
  expect(out).not.toContain(PAUSE_TEXT)
  expect(out).toContain('Étape suivante')
})

test('workflow de CI modifié : refusé à l’étape CI, alors que les tests étaient passés', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await runTests($)
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante')
  w.g.runs = green(SHA)
  w.g.changed = '.github/workflows/ci.yml\n'
  const out = String((await report($, 'ci')).result)
  expect(out).toContain(PAUSE_TEXT)
  expect(out).toContain('.github/workflows/ci.yml')
})

test('fichier normal modifié : l’étape est acceptée', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await runTests($)
  w.g.changed = 'src/app.ts\nREADME.md\n'
  w.g.porcelain = ' M src/other.ts\n?? docs/new.md'
  const out = String((await report($, 'tests')).result)
  expect(out).not.toContain(PAUSE_TEXT)
  expect(out).toContain('Étape suivante')
})

test('contournement par sed -i : la commande passe la garde, mais la différence git la rattrape', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  // Le modèle modifie le test avec sed : aucun outil Edit/Write n'est vu par le mod.
  const sed = await $.tool.call(bash("sed -i '' 's/expect(1)/expect(2)/' tests/a.test.ts"))
  expect(sed.deny).toBeUndefined()
  w.g.porcelain = ' M tests/a.test.ts' // ce que git status révèle, quel que soit l'outil
  await runTests($)
  const out = String((await report($, 'tests')).result)
  expect(out).toContain(PAUSE_TEXT)
  expect(out).toContain('tests/a.test.ts')
})

test('prod : un fichier protégé modifié après la CI verte met le pilote en pause avant la prod', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await runTests($)
  await report($, 'tests')
  w.g.runs = green(SHA)
  await report($, 'ci')
  w.g.porcelain = '?? tests/sneaky.spec.ts'
  const out = String((await report($, 'prod')).result)
  expect(out).toContain(PAUSE_TEXT)
  expect(out).toContain('tests/sneaky.spec.ts')
})

test('git illisible : le contrôle échoue fermé (pause), sans question', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await runTests($)
  w.state.failGit = true
  const out = String((await report($, 'tests')).result)
  expect(out).toContain('contrôle git impossible')
})
