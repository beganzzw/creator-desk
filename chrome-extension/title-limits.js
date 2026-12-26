// Logical channels inherit the platform limit. Unknown or merged fields have no forced cutoff.
const limits = new Map(Object.entries({ xhs:20, channels:16, wechat:64, douyin:30, bilibili:80, youtube:100 }))
export const titleLimit = platform => limits.get(String(platform).split('__')[0]) ?? 0
export const titleLength = title => Array.from(String(title ?? '').trim()).length
