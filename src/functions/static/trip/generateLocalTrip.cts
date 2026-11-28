import { writeFileSync, readdirSync, readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { spawnSync } from 'child_process'
import { CompiletimeTrip, Continent, Country, CompiletimeStep } from '../../../../src/types/trip'
import { dirNameToName, encodeStepMedia } from './utils'

const jpegDimensions = (path: string): [width: number, height: number] => {
  const data = readFileSync(path)
  let width = 0
  let height = 0
  let orientation = 1

  for (let offset = 2; offset < data.length - 9;) {
    if (data[offset] !== 0xff) break
    const marker = data[offset + 1]
    if (marker === 0xda || marker === 0xd9) break
    const length = data.readUInt16BE(offset + 2)
    if (length < 2) break

    if (marker === 0xe1) {
      const exif = data.subarray(offset + 4, offset + 2 + length)
      if (exif.toString('ascii', 0, 6) === 'Exif\0\0') {
        const tiff = exif.subarray(6)
        const littleEndian = tiff.toString('ascii', 0, 2) === 'II'
        const ifdOffset = littleEndian ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)
        const entries = littleEndian ? tiff.readUInt16LE(ifdOffset) : tiff.readUInt16BE(ifdOffset)
        for (let i = 0; i < entries; i++) {
          const entry = ifdOffset + 2 + i * 12
          const tag = littleEndian ? tiff.readUInt16LE(entry) : tiff.readUInt16BE(entry)
          if (tag !== 0x0112) continue
          orientation = littleEndian ? tiff.readUInt16LE(entry + 8) : tiff.readUInt16BE(entry + 8)
        }
      }
    }

    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      height = data.readUInt16BE(offset + 5)
      width = data.readUInt16BE(offset + 7)
    }
    offset += 2 + length
  }

  if (!width || !height) throw new Error(`${path}: could not read JPEG dimensions`)
  return orientation >= 5 && orientation <= 8 ? [height, width] : [width, height]
}

const videoDimensions = (path: string): [width: number, height: number] => {
  const result = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'json',
      path
    ],
    { encoding: 'utf8' }
  )
  if (result.status !== 0) throw new Error(`${path}: ffprobe failed: ${result.stderr}`)
  const stream = JSON.parse(result.stdout).streams?.[0]
  if (!stream?.width || !stream?.height) throw new Error(`${path}: could not read video dimensions`)
  return [stream.width, stream.height]
}

const mediaDimensions = (media: string, stepMediaDir: string) =>
  [...media].map((type, index): [width: number, height: number] =>
    type === 'p'
      ? jpegDimensions(join(stepMediaDir, `${index}.jpg`))
      : videoDimensions(join(stepMediaDir, `${index}-video.webm`))
  )

const loadStepData = (step: CompiletimeStep, stepDir: string) => {
  const files = readdirSync(stepDir)
  const dataFile = files.find((file) => file.endsWith('.json'))
  if (!dataFile) {
    console.warn(`No data file found for step ${step.id} in ${stepDir}`)
    return
  }
  console.log(`Loading step data from ${dataFile} for step ${step.id}`)
  const dataPath = join(stepDir, dataFile)
  const data = JSON.parse(readFileSync(dataPath, 'utf-8'))
  // TODO: validate
  step.name = data.name
  step.shortName = data.shortName
  step.date = data.date
  step.degrees = data.degrees
}

const generateTripMetadata = async (slug: string): Promise<CompiletimeTrip> => {
  const trip: CompiletimeTrip = { continents: [] }
  const tripMediaDir = join('public', 'media', 'trips', slug)
  const tripDataDir = join('public', 'data', 'trips', slug)
  let stepCount = 1

  const continentsDirNames = readdirSync(tripMediaDir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name)
    .sort()

  for (const continentDirName of continentsDirNames) {
    const continent: Continent<Country<CompiletimeStep>> = {
      name: dirNameToName(continentDirName),
      countries: []
    }
    trip.continents.push(continent)
    const contMediaDir = join(tripMediaDir, continentDirName)
    const contDataDir = join(tripDataDir, continentDirName)
    const countriesDirNames = readdirSync(contDataDir, { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory())
      .map((dirent) => dirent.name)
      .sort()

    for (const countryDirName of countriesDirNames) {
      const country: Country<CompiletimeStep> = {
        name: dirNameToName(countryDirName),
        steps: []
      }
      continent.countries.push(country)
      const countryMediaDir = join(contMediaDir, countryDirName)
      const countryDataDir = join(contDataDir, countryDirName)
      const stepsDirNames = readdirSync(countryDataDir, { withFileTypes: true })
        .filter((dirent) => dirent.isDirectory())
        .map((dirent) => dirent.name)
        .sort((a, b) => {
          const aNum = parseInt(a.split('-')[1].trim(), 10)
          const bNum = parseInt(b.split('-')[1].trim(), 10)
          return aNum - bNum
        })

      for (const stepDirName of stepsDirNames) {
        const step: CompiletimeStep = {
          id: stepCount++,
          name: '',
          shortName: '',
          date: '',
          degrees: '',
          media: '',
          dimensions: []
        }
        country.steps.push(step)
        const stepDataDir = join(countryDataDir, stepDirName)
        const stepMediaDir = join(countryMediaDir, stepDirName)
        // Git drops empty dirs, so steps without media may have no media dir
        const stepFiles = (existsSync(stepMediaDir) ? readdirSync(stepMediaDir) : []).sort(
          (a, b) => {
            const aIdx = parseInt(a.match(/^(\d+)/)?.[1] ?? '0', 10)
            const bIdx = parseInt(b.match(/^(\d+)/)?.[1] ?? '0', 10)
            return aIdx - bIdx
          }
        )
        loadStepData(step, stepDataDir)
        step.media = encodeStepMedia(stepFiles)
        step.dimensions = mediaDimensions(step.media, stepMediaDir)
      }
    }
  }
  return trip
}

;(async () => {
  const slug = process.argv[2]
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    console.error(
      'Usage: ts-node --project tsconfig.node.json src/functions/static/trip/generateLocalTrip.cts <slug>'
    )
    process.exit(1)
  }
  const trip: CompiletimeTrip = await generateTripMetadata(slug)
  const outputPath = `src/data/trips/${slug}.metadata.ts`
  const output = `// GENERATED file — do not edit manually
import { CompiletimeTrip } from '/@/types/trip'
export const initialTripData: CompiletimeTrip = ${JSON.stringify(trip)}`

  writeFileSync(outputPath, output)
  console.log(`✅ ${outputPath} generated`)
})()
