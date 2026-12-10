// Reader errors may contain private URLs, page text, headers and local paths.
// Only protocol constants leave the process. Keep an unknown cause out of the automatic retry budget.
const reasons = new Set(`account_changed account_mismatch account_unverified album_filter_unverified album_table_unverified
  ambiguous_title ambiguous_work browser_error creator_navigation_failed creator_page_unverified creator_read_failed creator_route_unverified
  detail_identity_unverified detail_metric_unavailable detail_publish_time_unverified detail_route_unverified detail_time_limit detail_unavailable
  detail_video_unverified detail_work_unverified duplicate_id followers_unavailable invalid_follower_observation invalid_job_file invalid_job_path
  invalid_job invalid_params invalid_resume invalid_work_reference list_changed list_filter_unverified list_incomplete list_unverified login_required login_handoff_failed
  low_sample managed_work_unverified metrics_unavailable page_limit pagination_repeated pagination_stalled pagination_unverified permission_denied
  pin_metrics_unverified profile_unavailable profile_mismatch profile_unverified space_unavailable publication_list_missing read_time_limit resume_page_missing unmapped_work_reference unreadable_id unreadable_metrics
  unreadable_row unreadable_rows unsupported_account_mode unsupported_list_layout unsupported_platform unverified_result work_missing work_not_found
  work_owner_mismatch work_unavailable reader_unavailable browser_timeout browser_disconnected browser_context_lost`.split(/\s+/))

export function readerReason(error) {
  const message = typeof error === 'string' ? error : error?.message
  if (reasons.has(message)) return message
  const code = error?.code
  // execFile includes the entire command and child output in its exception message.
  const diagnostic = error?.cmd ? '' : String(message ?? '')
  if (error?.status === 401 || /login required|sign[ -]?in required|请先登录|需要(?:手动)?登录/i.test(diagnostic)) return 'login_required'
  if (error?.status === 403 || ['EACCES', 'EPERM'].includes(code) || /permission denied|access denied|forbidden|not allowed|unauthorized|\bHTTP\s*403\b|权限不足|无权访问/i.test(diagnostic)) return 'permission_denied'
  if (/account mismatch|owner mismatch|账号不符/i.test(diagnostic)) return 'account_mismatch'
  if (code === 'ENOENT' || code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'reader_unavailable'
  if (['ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(code) || error?.name === 'TimeoutError' || /\b(?:ERR_TIMED_OUT|timeout|timed out)\b/i.test(diagnostic)) return 'browser_timeout'
  if (['ECONNRESET', 'EPIPE', 'ECONNREFUSED'].includes(code) || /\b(?:ECONNRESET|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|target closed|browser (?:has )?disconnected|connection (?:was )?closed|target page, context or browser has been closed)\b/i.test(diagnostic)) return 'browser_disconnected'
  if (/execution context (?:was )?destroyed|cannot find context with specified id|frame was detached/i.test(diagnostic)) return 'browser_context_lost'
  return 'browser_error'
}

export const temporaryReaderReasons = new Set(['browser_timeout', 'browser_disconnected', 'browser_context_lost'])
