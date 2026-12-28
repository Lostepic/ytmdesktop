(function (resume) {
  const ytmStore = window.__YTMD_HOOK__.ytmStore;
  const player = window.__YTMD_PLAYER__;
  let lastStoreSnapshot = null;
  let storeUpdateTimer;
  let lastProgressSentAt = -Infinity;
  let boundApi;
  let detachPlayer;
  let videoPlayer;
  // The embedded video player can enter an ad before the music store catches
  // up. Observe only the player's class, not page-wide browsing mutations.
  const adObserver = new MutationObserver(checkAdTransition);
  function adIsPlaying(state) {
    if (!videoPlayer?.isConnected) {
      adObserver.disconnect();
      videoPlayer = document.getElementById("movie_player") ?? document.querySelector("ytmusic-player .html5-video-player");
      if (videoPlayer) adObserver.observe(videoPlayer, { attributes: true, attributeFilter: ["class"] });
    }
    return state.player?.adPlaying === true || !!videoPlayer?.matches(".ad-showing, .ad-interrupting");
  }

  function getLikeStatus(state, videoId) {
    return (
      state.likeStatus?.videos?.[videoId] ??
      player.getController(document.querySelector("ytmusic-player-bar ytmusic-like-button-renderer"))?.data?.likeStatus ??
      "UNKNOWN"
    );
  }

  function sendStoreState() {
    // We don't want to see everything in the store as there can be some sensitive data so we only send what's necessary to operate
    const state = ytmStore.getState();
    const api = player.getPlayerApi();
    bindPlayer(api);
    const videoId = api?.getPlayerResponse?.()?.videoDetails?.videoId;
    const likeStatus = getLikeStatus(state, videoId);
    const volume = state.player?.volume;
    // Don't mark the first queue as delivered while the player is still initializing.
    if (!Number.isFinite(volume) || volume < 0 || volume > 100) return;
    const adPlaying = adIsPlaying(state);
    const muted = state.player.muted;

    const snapshot = { queue: state.queue ?? null, likeStatus, volume, adPlaying, muted };
    const queueChanged = !lastStoreSnapshot || lastStoreSnapshot.queue !== snapshot.queue;
    if (
      !queueChanged &&
      lastStoreSnapshot.likeStatus === snapshot.likeStatus &&
      lastStoreSnapshot.volume === snapshot.volume &&
      lastStoreSnapshot.adPlaying === snapshot.adPlaying &&
      lastStoreSnapshot.muted === snapshot.muted
    ) {
      return;
    }
    // Avoid copying the entire playlist through the context bridge and IPC on
    // volume, mute, ad or like changes. null explicitly clears the previous queue.
    const adEnded = lastStoreSnapshot?.adPlaying && !adPlaying;
    lastStoreSnapshot = snapshot;
    window.ytmd.sendStoreUpdate(queueChanged ? snapshot.queue : undefined, likeStatus, volume, muted, adPlaying);
    if (adEnded) publishTrack(api);
  }

  // Don't wait for the normal 100ms queue/volume batch to mute or restore
  // audio. A playing event also covers a replacement video player.
  function checkAdTransition() {
    const playing = adIsPlaying(ytmStore.getState());
    if (playing !== (lastStoreSnapshot?.adPlaying ?? false)) sendStoreState();
    return playing;
  }

  function scheduleStoreState() {
    if (ytmStore.getState().player?.adPlaying === true && !lastStoreSnapshot?.adPlaying) return sendStoreState();
    if (lastStoreSnapshot?.adPlaying) checkAdTransition();
    if (storeUpdateTimer !== undefined) return;
    storeUpdateTimer = setTimeout(() => {
      storeUpdateTimer = undefined;
      sendStoreState();
    }, 100);
  }

  // A pre-roll and a track have separate timelines. Don't consume the saved
  // position until YouTube has a seekable instance of the *same* recording.
  function restorePosition(api, state) {
    if (!resume || !api || adIsPlaying(ytmStore.getState())) return false;
    const details = api.getPlayerResponse?.()?.videoDetails;
    if (details?.videoId !== resume.id || ![1, 2, 5].includes(state ?? api.getPlayerState?.())) return false;
    const target = resume;
    resume = null; // seekTo can synchronously emit another state change.
    if (details.isLive || Number(details.lengthSeconds) <= target.seconds) return false;
    try {
      api.seekTo(target.seconds);
    } catch {
      // Some players report cued before their media source is ready.
      resume = target;
      return false;
    }
    lastProgressSentAt = performance.now();
    window.ytmd.sendVideoProgress(target.seconds);
    return true;
  }

  function publishTrack(api) {
    const state = ytmStore.getState();
    if (!api || adIsPlaying(state)) return;
    const details = api.getPlayerResponse?.()?.videoDetails;
    if (!details?.videoId) return; // A restored watch URL can still be loading.
    const current = player.getPlayerBar()?.currentItem;
    const item = current?.videoId && current.videoId !== details.videoId ? null : current;
    const title = item?.title?.runs?.map(run => run.text).join("");
    const album = item?.longBylineText?.runs?.find(
      run =>
        run.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === "MUSIC_PAGE_TYPE_ALBUM"
    );
    // The response belongs to YouTube and may be frozen or partially filled.
    const video = { ...details, title: title || details.title, thumbnail: item?.thumbnail ?? details.thumbnail };
    window.ytmd.sendVideoData(
      video,
      api.getPlaylistId?.(),
      album ? { id: album.navigationEndpoint.browseEndpoint.browseId, text: album.text } : null,
      getLikeStatus(state, details.videoId),
      !!title
    );
    restorePosition(api);
  }

  // YouTube can replace the underlying player while keeping the same page.
  // Rebind once per API, and ignore callbacks queued by a retired instance.
  function bindPlayer(api) {
    if (boundApi === api) return;
    detachPlayer?.();
    detachPlayer = undefined;
    if (!api?.addEventListener) return;
    boundApi = api;
    const listeners = {
      onVideoProgress(progress) {
        if (api !== boundApi) return;
        const now = performance.now();
        if (now - lastProgressSentAt < 500 || checkAdTransition()) return;
        // An ad-end transition may have sought to the saved position while
        // handling this progress tick; never send its stale time afterwards.
        if (now <= lastProgressSentAt || restorePosition(api, 1)) return;
        lastProgressSentAt = now;
        window.ytmd.sendVideoProgress(progress);
      },
      onStateChange(state) {
        if (api !== boundApi) return;
        restorePosition(api, state);
        window.ytmd.sendVideoState(state);
      },
      onVideoDataChange(event) {
        if (api !== boundApi) return;
        if (event?.playertype === 1 && (event.type === "dataloaded" || event.type === "dataupdated")) publishTrack(api);
      }
    };
    for (const [name, callback] of Object.entries(listeners)) api.addEventListener(name, callback);
    detachPlayer = () => {
      boundApi = undefined;
      for (const [name, callback] of Object.entries(listeners)) api.removeEventListener?.(name, callback);
    };
    publishTrack(api);
  }

  function onPlaying() {
    bindPlayer(player.getPlayerApi());
    checkAdTransition();
  }
  function onNavigate(event) {
    const selectedId = event.detail?.endpoint?.watchEndpoint?.videoId;
    if (selectedId && selectedId !== resume?.id) resume = null;
  }
  const unsubscribe = ytmStore.subscribe(scheduleStoreState);
  document.addEventListener("playing", onPlaying, true);
  document.addEventListener("yt-navigate", onNavigate, true);
  window.addEventListener(
    "pagehide",
    () => {
      clearTimeout(storeUpdateTimer);
      if (typeof unsubscribe === "function") unsubscribe();
      detachPlayer?.();
      adObserver.disconnect();
      document.removeEventListener("playing", onPlaying, true);
      document.removeEventListener("yt-navigate", onNavigate, true);
    },
    { once: true }
  );
  bindPlayer(player.getPlayerApi());
  checkAdTransition();
  scheduleStoreState();
  window.addEventListener("yt-action", e => {
    const detail = e.detail;
    if (detail?.actionName === "yt-service-request" && detail.args?.[1]?.createPlaylistServiceEndpoint) {
      const title = detail.args[2]?.create_playlist_title;
      detail.returnValue?.[0]?.ajaxPromise?.then(
        response => window.ytmd.sendCreatePlaylistObservation({ title, id: response?.data?.playlistId }),
        () => {} // A failed request didn't create a playlist.
      );
    } else if (detail?.actionName === "yt-handle-playlist-deletion-command") {
      window.ytmd.sendDeletePlaylistObservation(detail.args?.[0]?.handlePlaylistDeletionCommand?.playlistId);
    }
  });
});
