const normalizeJid = (jid = '') => String(jid).replace(/:\d+@/, '@');
const cleanNumber = (value = '') => String(value).replace(/[^0-9]/g, '');
const isPhoneJid = (jid = '') => normalizeJid(jid).endsWith('@s.whatsapp.net');
const candidateJid = value => {
    const normalized = normalizeJid(value);
    if (normalized.includes('@')) return normalized;
    const digits = cleanNumber(value);
    return digits && /^\+?[\d\s().-]+$/.test(String(value).trim())
        ? `${digits}@s.whatsapp.net`
        : normalized;
};

function participantJids(participant) {
    if (!participant || typeof participant !== 'object') return [];
    const ids = [participant.id, participant.jid, participant.lid]
        .filter(value => typeof value === 'string' && value.includes('@'))
        .map(normalizeJid);
    const phoneNumber = String(participant.phoneNumber || '').trim();
    if (phoneNumber) {
        const normalized = normalizeJid(phoneNumber);
        if (normalized.includes('@')) ids.push(normalized);
        else if (/^\+?[\d\s().-]+$/.test(phoneNumber)) {
            const digits = cleanNumber(phoneNumber);
            if (digits) ids.push(`${digits}@s.whatsapp.net`);
        }
    }
    return [...new Set(ids.filter(Boolean))];
}

function messageParticipantCandidates(message = {}, rawMessage = {}) {
    // Never use contextInfo.participant / participantAlt here: they identify
    // the author of the quoted message on replies, not the member who sent
    // the reply. Including them made an admin who quoted a member get
    // moderated under the member's identity.
    return [...new Set([
        message?.sender,
        message?.key?.participant,
        rawMessage?.key?.participant,
        message?.key?.participantAlt,
        rawMessage?.key?.participantAlt,
    ].filter(Boolean).map(normalizeJid))];
}

function findMatchingParticipant(metadata, candidates = []) {
    const participants = metadata?.participants || [];
    const normalized = candidates.filter(Boolean).map(normalizeJid);
    // Follow candidate priority so the current sender identity wins over
    // weaker fallback identities, regardless of metadata participant order.
    for (const candidate of normalized) {
        const participant = participants.find(entry =>
            participantJids(entry).includes(candidate)
        );
        if (participant) return participant;
    }
    return null;
}

function isAdminParticipant(metadata, candidates = []) {
    const participant = findMatchingParticipant(metadata, candidates);
    return participant?.admin === 'admin' || participant?.admin === 'superadmin';
}

async function resolvePhoneJid(sock, candidates = []) {
    const values = [...new Set(candidates.filter(Boolean).map(candidateJid))];
    const direct = values.find(isPhoneJid);
    if (direct) return direct;

    const mapper = sock?.signalRepository?.lidMapping;
    if (mapper?.getPNForLID) {
        for (const jid of values.filter(value => value.endsWith('@lid'))) {
            try {
                const mapped = normalizeJid(await mapper.getPNForLID(jid) || '');
                if (isPhoneJid(mapped)) return mapped;
            } catch {}
        }
    }

    return null;
}

async function resolvePhoneJidWithMetadata(sock, chatId, candidates = [], suppliedMetadata = null) {
    const direct = await resolvePhoneJid(sock, candidates);
    if (direct) return direct;

    if (!String(chatId).endsWith('@g.us')) return null;
    const metadata = suppliedMetadata
        || await sock.groupMetadata?.(chatId)?.catch?.(() => null)
        || null;
    if (!metadata?.participants) return null;

    const wanted = new Set(candidates.filter(Boolean).map(candidateJid));
    for (const participant of metadata.participants) {
        const ids = [participant.id, participant.lid, participant.jid, participant.phoneNumber]
            .filter(Boolean)
            .map(candidateJid);
        if (ids.some(jid => wanted.has(jid))) {
            const phone = [participant.phoneNumber, participant.id, participant.jid]
                .filter(Boolean).map(candidateJid).find(isPhoneJid);
            if (phone) return phone;
        }
    }
    return null;
}

async function resolveMentionedJidsWithMetadata(sock, chatId, candidates = [], suppliedMetadata = null) {
    const resolved = [];
    for (const candidate of [...new Set(candidates.filter(Boolean))]) {
        const jid = await resolvePhoneJidWithMetadata(sock, chatId, [candidate], suppliedMetadata);
        if (jid && !resolved.includes(jid)) resolved.push(jid);
    }
    return resolved;
}

async function identityVariants(sock, jid) {
    const normalized = normalizeJid(jid);
    const variants = new Set(normalized ? [normalized] : []);
    const mapper = sock?.signalRepository?.lidMapping;

    try {
        if (normalized.endsWith('@lid') && mapper?.getPNForLID) {
            const pn = await mapper.getPNForLID(normalized);
            if (pn) variants.add(normalizeJid(pn));
        } else if (normalized.endsWith('@s.whatsapp.net') && mapper?.getLIDForPN) {
            const lid = await mapper.getLIDForPN(normalized);
            if (lid) variants.add(normalizeJid(lid));
        }
    } catch {}

    return variants;
}

async function identitiesOverlap(sock, left, right) {
    const [leftVariants, rightVariants] = await Promise.all([
        identityVariants(sock, left),
        identityVariants(sock, right),
    ]);
    return [...leftVariants].some(jid => rightVariants.has(jid));
}

function getContextInfo(m) {
    return m?.msg?.contextInfo
        || m?.message?.extendedTextMessage?.contextInfo
        || m?.message?.imageMessage?.contextInfo
        || m?.message?.videoMessage?.contextInfo
        || {};
}

async function resolveCommandTarget(sock, m, rawValue = '') {
    const contextInfo = getContextInfo(m);
    const candidates = [
        ...(m?.mentionedJid || []),
        ...(contextInfo.mentionedJid || []),
        m?.quoted?.sender,
        m?.quoted?.key?.participant,
        contextInfo.participantAlt,
        contextInfo.participant,
    ];

    // WhatsApp may place a LID's numeric representation in rawValue even
    // when the user actually mentioned a contact. Resolve the identity first;
    // only use raw numeric text when no mention/reply identity is available.
    const resolved = await resolvePhoneJidWithMetadata(sock, m?.chat, candidates);
    if (resolved) return resolved;

    const explicitNumber = cleanNumber(rawValue);
    return explicitNumber ? `${explicitNumber}@s.whatsapp.net` : null;
}

module.exports = {
    cleanNumber,
    getContextInfo,
    identitiesOverlap,
    identityVariants,
    isPhoneJid,
    findMatchingParticipant,
    isAdminParticipant,
    messageParticipantCandidates,
    normalizeJid,
    participantJids,
    resolveCommandTarget,
    resolveMentionedJidsWithMetadata,
    resolvePhoneJid,
    resolvePhoneJidWithMetadata,
};
