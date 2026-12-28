module.exports = {
    name: 'adminbadge',
    alias: ['admintag'],
    desc: 'Show admin badge',
    category: 'Group',
    admin: true,
    group: true,
    usage: `${prefix}adminbadge`,
    execute: async (sock, m, { reply, q }) => {
        try {
            const text = (q || '').trim()
            const off = ['off', 'remove', 'clear'].includes(text.toLowerCase())
            const label = off || text.toLowerCase() === 'on' ? '' : text.slice(0, 30)

            await sock.relayMessage(m.chat, {
                protocolMessage: {
                    type: 30,
                    memberLabel: {
                        label,
                        showAdminBadge: !off
                    }
                }
            }, {})

            await sock.sendMessage(m.chat, { text: 'âš‰' })
        } catch (e) {
            reply('âœ˜ ' + (e.message || e))
        }
    }
}
