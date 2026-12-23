import exifr from 'exifr'
import { describe, expect, it } from 'vitest'
import { buildExif, embedExif, fraction } from '../../src/lightroom/image/metadata'

const details = {
  Make: 'Nikon', Model: 'D3S', ExposureTime: 1 / 250, FNumber: 2.8, ISO: 800, FocalLength: 85,
  DateTimeOriginal: '2024:05:06 07:08:09', LensModel: '85mm f/1.4', ExposureCompensation: -0.33, Orientation: 6,
  GPSLatitudeRef: 'N', GPSLatitude: [40, 26, 46.3], GPSLongitudeRef: 'W', GPSLongitude: [79, 58, 56]
}

describe('camera details', () => {
  it('writes shutter speeds the way cameras do', () => {
    expect(fraction(1 / 250)).toEqual([1, 250])
    expect(fraction(0.6)).toEqual([6000, 10000])
  })
  it('can be read back', async () => {
    const tags = await exifr.parse(buildExif(details, 'all', 600, 400, ['snow', 'été']), { tiff: true, exif: true, gps: true, reviveValues: false })
    expect(tags).toMatchObject({ Make: 'Nikon', Model: 'D3S', FNumber: 2.8, ISO: 800, FocalLength: 85, LensModel: '85mm f/1.4', DateTimeOriginal: '2024:05:06 07:08:09', ExifImageWidth: 600 })
    expect(tags.ExposureTime).toBeCloseTo(0.004)
    expect(tags.ExposureCompensation).toBeCloseTo(-0.33)
    expect(tags.latitude).toBeCloseTo(40.4462, 3)
    expect(tags.longitude).toBeCloseTo(-79.9822, 3)
  })
  it('leaves the location out when asked', async () => {
    const tags = await exifr.parse(buildExif(details, 'no-location', 600, 400), { gps: true })
    expect(tags.latitude).toBeUndefined()
    expect(tags.Model).toBe('D3S')
  })
  it('goes right after the start of a JPEG', () => {
    const out = embedExif(Uint8Array.of(0xff, 0xd8, 0xff, 0xdb), 'image/jpeg', new Uint8Array(10), 1, 1)
    expect([...out.slice(0, 6)]).toEqual([0xff, 0xd8, 0xff, 0xe1, 0, 18])
    expect(out).toHaveLength(4 + 4 + 6 + 10)
  })
})
