import { Html, Head, Main, NextScript } from 'next/document'

export default function Document() {
  return <Html lang="zh-CN"><Head>
    <meta name="theme-color" content="#f5f5f7" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" href="/favicon.ico" />
    <link rel="apple-touch-icon" href="/icons/workbench-192.png" />
  </Head><body><Main /><NextScript /></body></Html>
}
