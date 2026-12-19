const axios = require('axios')

function parseQuiz(content) {
    if (!content) return null
    const text = String(content).replace(/```json/gi, '').replace(/```/g, '')
    const starts = []
    let idx = text.indexOf('{"title"')
    while (idx >= 0) {
        starts.push(idx)
        idx = text.indexOf('{"title"', idx + 1)
    }
    if (!starts.length && text.indexOf('{') >= 0) starts.push(text.indexOf('{'))

    for (let i = starts.length - 1; i >= 0; i--) {
        const slice = text.slice(starts[i], text.lastIndexOf('}') + 1)
        try {
            const quiz = JSON.parse(slice)
            if (Array.isArray(quiz.questions) && quiz.questions.length) return quiz
        } catch (e) {}
    }
    return null
}

module.exports = {
    name: 'chatquiz',
    desc: 'Generate quiz from topic or replied chat',
    category: 'AI',
    usage: `${prefix}chatquiz <topic>`,
    owner: false,

    execute: async (sock, m, { reply, args, text, q }) => {
        try {
            let input = (text || q || (Array.isArray(args) ? args.join(' ') : args) || '').trim()
            if (/^[./!#]chatquiz\b/i.test(input)) input = input.replace(/^[./!#]chatquiz\s*/i, '').trim()

            const quotedText = m.quoted?.text || m.quoted?.body || m.quoted?.message?.conversation || m.quoted?.message?.extendedTextMessage?.text || m.quoted?.message?.imageMessage?.caption || m.quoted?.message?.videoMessage?.caption || ''
            const source = input || quotedText.trim()

            if (!source) {
                return reply(`╭─❍ *CRYSNOVA AI V2.0*\n│ ✘ Give topic or reply a message.\n│ ✦ Example: ${prefix}chatquiz football\n│ ✦ Example: ${prefix}chatquiz 3 Nigerian history\n╰──────────────────`)
            }

            let count = 5
            let topic = source
            const countMatch = source.match(/^(\d{1,2})\s+(.+)$/s)
            if (countMatch && !quotedText) {
                count = Math.min(10, Math.max(1, parseInt(countMatch[1])))
                topic = countMatch[2].trim()
            }

            await reply('_*✪ Generating quiz...*_')

            const prompt = `Generate a quiz with exactly ${count} questions about this topic or chat text:

${topic}

Return ONLY valid JSON, no markdown, in this exact shape:
{"title":"short quiz title","subject":"short subject","questions":[{"question":"question text","options":["option A","option B","option C","option D"],"correct":0,"explanation":"why correct answer is correct"}]}

Rules:
- Each question must have exactly 4 options
- correct is index 0 to 3, shuffle correct position
- Match language of topic, if topic na Nigerian Pidgin, use Pidgin
- Questions must be clear and factual`

            let quiz = null
            const errors = []

            for (const mode of ['thesync', 'quick', 'reasoning']) {
                try {
                    let content = ''
                    let status = 0

                    if (mode == 'thesync') {
                        const res = await axios.get('https://apis.thesync.my.id/api/v1/ai/deepai', {
                            params: {
                                text: prompt,
                                sysPrompt: 'You are a quiz generator. Return only valid JSON, no markdown, no extra text.'
                            },
                            timeout: 60000,
                            validateStatus: () => true
                        })
                        status = res.status
                        content = res.data?.result || res.data?.response || res.data?.text || ''
                    } else {
                        const res = await axios.post('https://cody.crysnovax.com/' + mode, {
                            messages: [{ role: 'user', content: prompt }],
                            max_tokens: 3000,
                            temperature: 0.7
                        }, {
                            headers: { 'content-type': 'application/json' },
                            timeout: 120000,
                            validateStatus: () => true
                        })
                        status = res.status
                        const message = res.data?.choices?.[0]?.message || {}
                        content = message.content || message.reasoning_content || res.data?.response || res.data?.text || res.data?.content || res.data?.result || ''
                    }

                    quiz = parseQuiz(content)
                    if (quiz) break
                    errors.push(mode + ' HTTP ' + status + ' no JSON ' + String(content).slice(0, 150))
                } catch (err) {
                    errors.push(mode + ': ' + err.message)
                }
            }

            if (!quiz) throw new Error(errors.join(' | '))

            const questions = (quiz.questions || []).filter(item =>
                item.question && Array.isArray(item.options) && item.options.length == 4 &&
                Number.isInteger(item.correct) && item.correct >= 0 && item.correct <= 3
            ).slice(0, count)

            if (!questions.length) throw new Error('AI quiz format no correct')

            const studyText = t => ({ __typename: "GenAIStudyMarkdownText", text: String(t) })
            const quizPayload = {
                __typename: "GenAIUnifiedResponse",
                response_id: require('crypto').randomUUID(),
                sections: [{
                    __typename: "GenAIUnifiedResponseSection",
                    view_model: {
                        __typename: "GenAISingleLayoutViewModel",
                        primitive: {
                            __typename: "GenAILabelPrimitive",
                            text: "⚉ CODY CHAT QUIZ",
                            variant: "POSITIVE",
                            background_color_override: "#0B3D2EFF",
                            text_color_override: "#FFFFFFFF"
                        }
                    }
                }, {
                    __typename: "GenAIUnifiedResponseSection",
                    view_model: {
                        __typename: "GenAISingleLayoutViewModel",
                        primitive: {
                            __typename: "GenAIQuizPrimitive",
                            title: String(quiz.title || topic).slice(0, 80),
                            subject: String(quiz.subject || 'Quiz').slice(0, 40),
                            questions: questions.map(item => ({
                                __typename: "GenAIQuizQuestion",
                                question: studyText(item.question),
                                options: item.options.map(studyText),
                                correct_indices: [item.correct],
                                explanation: studyText(item.explanation || '')
                            }))
                        }
                    }
                }]
            }

            await sock.relayMessage(m.chat, {
                botForwardedMessage: {
                    message: {
                        richResponseMessage: {
                            messageType: 1,
                            unifiedResponse: {
                                data: Buffer.from(JSON.stringify(quizPayload)).toString("base64")
                            },
                            contextInfo: { isForwarded: true, forwardOrigin: 4 }
                        }
                    }
                }
            }, {})

        } catch (err) {
            await reply(`╭─❍ *CRYSNOVA AI V2.0*\n│ ✘ Chat quiz failed.\n│ ✦ ${String(err.message || err).slice(0, 300)}\n╰──────────────────`)
        }
    }
}
