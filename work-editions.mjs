export const editionLabels = { domestic: '国内版', overseas: '海外版' }

export function editionForPlatform(platform) {
  return platform === 'youtube' ? 'overseas' : 'domestic'
}
