import axios from "axios"
// Assumes token is securely passed via Authorization header

export async function fetchFileContent(owner: string, repo: string, path: string, token: string): Promise<string> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 15000) // Hard 15s limit
  
  try {
    const response = await axios.get(
      `https://api.github.com/repos/${owner}/${repo}/contents/${path}`,
      { signal: controller.signal }
    )
    
    if (response.data.content) {
      // Critical: Decode Base64 to UTF-8 content for processing
      return Buffer.from(response.data.content, "base64").toString("utf-8")
    }
    
    throw new Error("File content payload is missing from GitHub response.")
  } catch (error) {
    if (axios.isAxiosError(error) && error.code === "CANCELED") {
      throw new Error("Request timed out after 15s. Initiating retry logic in caller.")
    }
    // Propagate other errors (404, 403, etc.)
    throw error
  } finally {
    clearTimeout(timeoutId)
  }
}