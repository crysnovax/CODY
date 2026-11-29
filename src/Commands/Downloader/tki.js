// .thenkiri / .movie — Thenkiri via social-dl
// Supports metadata, episode listing, and public CDN upload (mp4 link, no direct send).

const fs = require('fs/promises')
const path = require('path')
const { execFile } = require('child_process')
const { promisify } = require('util')
const execFileAsync = promisify(execFile)
const axios = require('axios')
const FormData = require('form-data')

module.exports = {
  name: 'thenkiri',
  alias: ['movie', 'nkiri'],
  desc: 'Search, browse and download movies/series from Thenkiri',

  execute: async (sock, m, { args, reply }) => {
    const q = args.join(' ').trim()

    if (!q) {
      return reply(
        `*🎬 Thenkiri*\n\n` +
        `*.thenkiri Avengers*\n` +
        `*.thenkiri Merlin*\n` +
        `*.thenkiri Merlin 1* — show episode 1\n` +
        `*.thenkiri Merlin 1 download* — upload episode 1 to public CDN\n` +
        `*.thenkiri Avengers download* — upload movie to public CDN`
      )
    }

    try {
      const dl = require('social-dl')

      const downloadMatch = q.match(/^(.+?)\s+download$/i)
      const downloadRequested = Boolean(downloadMatch)
      const query = downloadMatch ? downloadMatch[1].trim() : q

      const epMatch = query.match(/^(.+?)\s+(\d+)$/)
      const name = epMatch ? epMatch[1].trim() : query
      const wantEp = epMatch ? parseInt(epMatch[2], 10) : null

      //await reply(`*🔎 Searching Thenkiri...*\n_${name}_`)

      const s = await dl.thenkiriSearch(name)

      if (!s.results?.length) {
        return reply(`✘ No result found for *${name}*`)
      }

      const first = s.results[0]
      const d = await dl.thenkiriDetails(first.url)

      let selectedEpisode = null

      if (wantEp !== null) {
        selectedEpisode = d.episodes?.find(e => e.index === wantEp)

        if (!selectedEpisode) {
          return reply(`✘ Episode ${wantEp} was not found for *${d.title}*`)
        }
      }

      // DOWNLOAD + PUBLIC UPLOAD MODE
      if (downloadRequested) {
        if (selectedEpisode && (
          selectedEpisode.locked ||
          selectedEpisode.available === false
        )) {
          return reply(`✘ This episode is locked or unavailable.`)
        }

        const sourceUrl = selectedEpisode?.sourceUrl || first.url

        if (selectedEpisode && !sourceUrl) {
          return reply(`✘ No public source is available for this episode.`)
        }

        const downloadDir = path.join(process.cwd(), 'downloads')
        await fs.mkdir(downloadDir, { recursive: true })

        const safeName = String(d.title || name)
          .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
          .replace(/\s+/g, '.')
          .slice(0, 100)

        const epLabel = selectedEpisode
          ? `.EP${String(selectedEpisode.index).padStart(2, '0')}`
          : ''

        const tmpPath = path.join(
          downloadDir,
          `${safeName}${epLabel}.mkv`
        )

        // await reply(
        //   `*♲ Downloading...*\n\n` +
        //   `*Title:* ${d.title}\n` +
        //   (selectedEpisode ? `*Episode:* ${selectedEpisode.title}\n` : '') +
        //   `_Please wait..._`
        // )

        const savedPath = await dl.thenkiriDownload(sourceUrl, tmpPath)
        let stat = await fs.stat(savedPath)

        if (!stat.isFile() || stat.size === 0) {
          throw new Error('Downloaded file is empty or invalid.')
        }

        // Convert to mp4 if needed
        let mp4Path = savedPath
        if (!savedPath.toLowerCase().endsWith('.mp4')) {
          mp4Path = savedPath.replace(/\.[^.]+$/, '') + '.mp4'
          try {
            await execFileAsync('ffmpeg', ['-y', '-i', savedPath, '-c', 'copy', '-movflags', '+faststart', mp4Path])
          } catch (e) {
            await execFileAsync('ffmpeg', ['-y', '-i', savedPath, '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart', mp4Path])
          }
          await fs.unlink(savedPath).catch(() => {})
          stat = await fs.stat(mp4Path)
        }

        const fileName = path.basename(mp4Path)

        //await reply(`*☁️ Uploading to public CDN...*\n_${fileName}_`)

        // Upload to public CDN - uguu first, qu.ax fallback, catbox last
        const buf = await fs.readFile(mp4Path)
        let cdnUrl = ''

        // 1. uguu.se
        try {
          const form = new FormData()
          form.append('files[]', buf, { filename: fileName, contentType: 'video/mp4' })
          const res = await axios.post('https://uguu.se/upload.php', form, {
            headers: { ...form.getHeaders(), 'Origin': 'https://uguu.se', 'Referer': 'https://uguu.se/', 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' },
            timeout: 60000
          })
          cdnUrl = res.data?.files?.[0]?.url || ''
        } catch (e) { console.log('[THENKIRI] uguu failed, trying quax...') }

        // 2. qu.ax
        if (!cdnUrl) {
          try {
            const form2 = new FormData()
            form2.append('files[]', buf, { filename: fileName, contentType: 'video/mp4' })
            const res2 = await axios.post('https://qu.ax/upload.php', form2, {
              headers: { ...form2.getHeaders(), 'Origin': 'https://qu.ax', 'Referer': 'https://qu.ax/', 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' },
              timeout: 60000
            })
            cdnUrl = res2.data?.files?.[0]?.url || ''
          } catch (e) { console.log('[THENKIRI] quax failed too...') }
        }

        // 3. catbox.moe
        if (!cdnUrl) {
          try {
            const form3 = new FormData()
            form3.append('reqtype', 'fileupload')
            form3.append('fileToUpload', buf, { filename: fileName, contentType: 'video/mp4' })
            const res3 = await axios.post('https://catbox.moe/user/api.php', form3, {
              headers: { ...form3.getHeaders(), 'Origin': 'https://catbox.moe', 'Referer': 'https://catbox.moe/', 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36' },
              timeout: 60000
            })
            const txt = String(res3.data || '').trim()
            if (txt.startsWith('http')) cdnUrl = txt
          } catch (e) { console.log('[THENKIRI] catbox failed too...') }
        }

        // cleanup local file after upload
        await fs.unlink(mp4Path).catch(() => {})

        if (!cdnUrl || !cdnUrl.startsWith('http')) {
          throw new Error('Public CDN upload failed, try again.')
        }

        return reply(
          `*♲ Upload Complete*\n\n` +
          `*Title:* ${d.title}\n` +
          (selectedEpisode ? `*Episode:* ${selectedEpisode.title}\n` : '') +
          `*Size:* ${(stat.size / 1024 / 1024).toFixed(2)} MB\n` +
          `*Format:* MP4\n` +
          `*Link:* ${cdnUrl}\n\n` +
          `*Source:* Thenkiri`
        )
      }

      // METADATA MODE
      let txt =
        `*${d.title}*\n` +
        `${d.description || ''}\n\n` +
        `*Type:* ${d.mediaType}\n` +
        `*Link:* ${d.canonicalUrl}`

      if (d.episodes?.length) {
        txt += `\n\n*Episodes:* ${d.episodes.length}`

        const list = wantEp
          ? [selectedEpisode]
          : d.episodes.slice(0, 10)

        list.forEach(e => {
          txt += `\nEP ${e.index} — ${e.title}`
        })

        if (!wantEp && d.episodes.length > 10) {
          txt += `\n\n_Type: .thenkiri ${name} 1_`
        }

        if (wantEp) {
          txt += `\n\n_Download: .thenkiri ${name} ${wantEp} download_`
        }
      } else {
        txt += `\n\n_Download: .thenkiri ${name} download_`
      }

      if (d.poster) {
        await sock.sendMessage(
          m.chat,
          { image: { url: d.poster }, caption: txt },
          { quoted: m }
        )
      } else {
        await reply(txt)
      }

    } catch (err) {
      console.error('[THENKIRI]', err)

      return reply(
        `*✘ Thenkiri Error*\n\n` +
        `_${err.message || 'Something went wrong'}_`
      )
    }
  }
      }
