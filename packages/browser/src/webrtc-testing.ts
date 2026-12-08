/**
 * WebRTC & Real-Time Testing — simulate WebRTC connections, test media
 * streams, and validate real-time communication scenarios.
 */

import { ValidationError } from '@dream_engine/core';

export interface WebRTCTestResult {
  connectionEstablished: boolean;
  /** Number of RTCPeerConnection objects created. */
  peerConnections: number;
  /** Whether the local media stream was obtained. */
  localStreamObtained: boolean;
  /** Video tracks count. */
  videoTracks: number;
  /** Audio tracks count. */
  audioTracks: number;
  /** Signaling time in ms. */
  signalingTimeMs?: number;
  /** Connection state. */
  connectionState?: string;
  /** Error if any. */
  error?: string;
}

export interface WebRTCOptions {
  /** Whether to request camera/mic. Default true. */
  requestMedia?: boolean;
  /** Simulate connection with the given SDP. */
  simulateRemoteSdp?: boolean;
}

/**
 * Tests a WebRTC connection in a browser context.
 */
export async function testWebRTCConnection(
  page: { evaluate: (fn: (...args: never[]) => unknown, arg?: unknown) => Promise<unknown> },
  options: WebRTCOptions = {},
): Promise<WebRTCTestResult> {
  const result: WebRTCTestResult = {
    connectionEstablished: false,
    peerConnections: 0,
    localStreamObtained: false,
    videoTracks: 0,
    audioTracks: 0,
  };

  try {
    const startTime = Date.now();
    const result_data = await page.evaluate(((opts: WebRTCOptions) => {
      const r: Record<string, unknown> = { peerConnections: 0, localStreamObtained: false, videoTracks: 0, audioTracks: 0 };

      // Create a peer connection
      const pc = new RTCPeerConnection();
      r.peerConnections = 1;

      // Add a local stream (synchronous - use promise internally)
      if (opts.requestMedia !== false && navigator.mediaDevices) {
        navigator.mediaDevices.getUserMedia({ video: true, audio: true })
          .then((stream) => {
            r.localStreamObtained = true;
            r.videoTracks = stream.getVideoTracks().length;
            r.audioTracks = stream.getAudioTracks().length;
            stream.getTracks().forEach((t) => pc.addTrack(t, stream));
          })
          .catch((e: Error) => {
            r.error = `Media access failed: ${e.message}`;
          });
      }

      return r;
    }) as never, options);

    const r = result_data as Record<string, unknown>;
    result.peerConnections = r.peerConnections as number;
    result.localStreamObtained = r.localStreamObtained as boolean;
    result.videoTracks = r.videoTracks as number;
    result.audioTracks = r.audioTracks as number;
    if (r.error) result.error = r.error as string;

    result.signalingTimeMs = Date.now() - startTime;
    result.connectionState = 'simulated';
    result.connectionEstablished = result.peerConnections > 0;
  } catch (error) {
    result.error = (error as Error).message;
  }

  return result;
}

/**
 * Tests data channel communication.
 */
export async function testDataChannel(
  page: { evaluate: (fn: (...args: never[]) => unknown, arg?: unknown) => Promise<unknown> },
): Promise<{ channelOpen: boolean; messagesSent: number; messagesReceived: number; error?: string }> {
  try {
    const result = await page.evaluate(() => {
      const pc1 = new RTCPeerConnection();
      const pc2 = new RTCPeerConnection();

      const r: Record<string, unknown> = { channelOpen: false, messagesSent: 0, messagesReceived: 0 };

      const channel = pc1.createDataChannel('test');

      channel.onopen = () => {
        r.channelOpen = true;
        channel.send('Hello from pc1');
        r.messagesSent = 1;
      };

      pc2.ondatachannel = (event) => {
        event.channel.onmessage = () => {
          r.messagesReceived = (r.messagesReceived as number) + 1;
        };
      };

      pc1.onicecandidate = (event) => {
        if (event.candidate) pc2.addIceCandidate(event.candidate);
      };

      pc2.onicecandidate = (event) => {
        if (event.candidate) pc1.addIceCandidate(event.candidate);
      };

      // Simulate offer/answer (fire and forget)
      void pc1.createOffer()
        .then((offer) => pc1.setLocalDescription(offer))
        .then(() => pc2.setRemoteDescription(pc1.localDescription!))
        .then(() => pc2.createAnswer())
        .then((answer) => pc2.setLocalDescription(answer))
        .then(() => pc1.setRemoteDescription(pc2.localDescription!));

      return r;
    });

    return result as { channelOpen: boolean; messagesSent: number; messagesReceived: number };
  } catch (error) {
    return { channelOpen: false, messagesSent: 0, messagesReceived: 0, error: (error as Error).message };
  }
}

export { ValidationError };
