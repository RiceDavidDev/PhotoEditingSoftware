/** Camera RAW formats, decoded by LibRaw. */
export const RAW_EXTENSIONS = ['cr2', 'cr3', 'nef', 'nrw', 'arw', 'sr2', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw']
/** Formats that Chromium decodes itself. */
export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'avif']

export const extensionOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase()
export const isRawName = (name: string): boolean => RAW_EXTENSIONS.includes(extensionOf(name))
export const isPhotoName = (name: string): boolean => isRawName(name) || IMAGE_EXTENSIONS.includes(extensionOf(name))
