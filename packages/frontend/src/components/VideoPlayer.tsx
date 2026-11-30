import React from 'react';
import { api } from '../api/client.js';

interface VideoPlayerProps {
  videoId: string;
  title?: string;
  poster?: string;
}

export function VideoPlayer({ videoId, title, poster }: VideoPlayerProps): React.ReactElement {
  // Stream endpoint (byte ranges) rather than the download endpoint, so the
  // player can seek and start before the whole file has been transferred.
  const url = api.streamUrl(videoId);

  return (
    <div className="player-wrap">
      <video src={url} poster={poster} controls playsInline preload="metadata" />
      <div className="player-actions">
        <a
          href={api.downloadUrl(videoId)}
          download={title ? `${title}.mp4` : 'video.mp4'}
          className="btn btn--primary"
        >
          ⬇ Download MP4
        </a>
      </div>
    </div>
  );
}
