// Shared by the extension and local server. Fields describe operator observations only.
export function reportedPhases({status, reviewStatus, uploadStatus}) {
  if (uploadStatus !== undefined && uploadStatus !== 'uploaded') return null
  if (reviewStatus !== undefined && !['reviewing','approved'].includes(reviewStatus)) return null
  if (status === 'published' && reviewStatus === 'reviewing' || status === 'queued' && reviewStatus === 'approved') return null
  if ((uploadStatus || reviewStatus) && !['published','booked','queued'].includes(status)) return null
  return { ...(uploadStatus && {uploadStatus}), ...(reviewStatus && {reviewStatus}) }
}

// Legacy channel records only assert their own phase. Never reconstruct upload or approval history from a time.
export function publicationPhases(channel) {
  const {status, publicationSync} = channel
  const live = status === 'published'
  const cancelled = status === 'pending' && publicationSync?.status === 'cancelled'
  const failed = status === 'pending' && channel.reviewStatus === 'failed'
  const publicationStatus = live ? 'published' : cancelled ? 'cancelled' : status === 'booked' ? 'booked' : 'unpublished'
  const reviewStatus = failed ? 'failed' : cancelled ? undefined : ['review','queued'].includes(status) ? 'reviewing' :
    live && channel.reviewStatus !== 'approved' ? undefined : channel.reviewStatus
  const uploadStatus = status === 'uploaded' ? 'uploaded' : channel.uploadStatus
  return {publicationStatus, ...(reviewStatus && {reviewStatus}), ...(uploadStatus && {uploadStatus})}
}

// Additional observations are optional. The primary status continues to own the calendar.
export function planPhaseChoices(status) {
  const preparing = ['prepared','pending','planned'].includes(status)
  const uploadStatus = preparing ? ['not_uploaded','uploading','uploaded','failed'] : ['uploaded']
  const reviewStatus = preparing ? ['not_submitted'] : status === 'uploaded' ? ['not_submitted','reviewing'] :
    status === 'booked' ? ['reviewing','approved'] : status === 'published' ? ['approved'] : ['reviewing']
  return {uploadStatus, reviewStatus}
}
