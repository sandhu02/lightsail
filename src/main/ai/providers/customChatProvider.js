const { CHAT_SERVER_URL, QUERY_URL, TUNNEL_HEADERS } = require('../../../config/url')

async function customChatProvider(userPrompt, uid, session_id, pageContent) {
    if (!uid || uid === 'null' || uid === 'undefined' || String(uid).trim() === '') {
        uid = ''
    }

    let response
    try {
        response = await fetch(QUERY_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...TUNNEL_HEADERS
            },
            body: JSON.stringify({
                question: userPrompt, 
                uid: String(uid).trim(),
                session_id: session_id || '',
                html: pageContent || ''
            })    
        })
    } catch (networkError) {
        throw new Error(`Unable to connect to the chat server at ${QUERY_URL}. Please ensure the server is running and reachable at ${CHAT_SERVER_URL}. (${networkError.message})`)
    }

    if (!response.ok) {
        const errorBody = await response.text()
        throw new Error(`Backend server request failed (${response.status}): ${errorBody}`)
    }

    const data = await response.json()
    return data
}


module.exports = { customChatProvider }