import React, { useState, useEffect, useRef, useSyncExternalStore, useCallback } from 'react';
import ReactDOM from 'react-dom/client';
import { WebsimSocket } from 'websim'; 

const room = new WebsimSocket();

const getGameStates = () => {
    try {
        return room?.collection('gameState_v1')?.getList() ?? [];
    } catch (e) {
        console.error("Error calling getList for gameState_v1:", e);
        return []; 
    }
};

const subscribeGameStates = (callback) => {
    try {
        const collection = room?.collection('gameState_v1');
        if (collection && typeof collection.subscribe === 'function') {
            return collection.subscribe(callback);
        } else {
            console.warn("gameState_v1 collection not available for subscription yet.");
            return () => {};
        }
    } catch (e) {
        console.error("Error calling subscribe for gameState_v1:", e);
        return () => {};
    }
};

const getStrokes = () => {
    try {
        return room?.collection('stroke_v1')?.getList() ?? [];
    } catch (e) {
        console.error("Error calling getList for stroke_v1:", e);
        return [];
    }
};

const subscribeStrokes = (callback) => {
    try {
        const collection = room?.collection('stroke_v1');
        if (collection && typeof collection.subscribe === 'function') {
            return collection.subscribe(callback);
        } else {
            console.warn("stroke_v1 collection not available for subscription yet.");
            return () => {};
        }
    } catch (e) {
        console.error("Error calling subscribe for stroke_v1:", e);
        return () => {};
    }
};

const App = () => {
    const [gameState, setGameState] = useState(null); 
    const [brushColor, setBrushColor] = useState('#000000');
    const [brushSize, setBrushSize] = useState(5);
    const [hasDrawn, setHasDrawn] = useState(false);
    const [myUsername, setMyUsername] = useState(null);
    const [creatorUsername, setCreatorUsername] = useState(null);
    const drawingCanvasRef = useRef(null);
    const referenceCanvasRef = useRef(null);
    const [isDrawing, setIsDrawing] = useState(false);
    const [lastPos, setLastPos] = useState(null);
    const currentStrokePoints = useRef([]); 

    const gameStates = useSyncExternalStore(subscribeGameStates, getGameStates);
    const strokes = useSyncExternalStore(subscribeStrokes, getStrokes);

    useEffect(() => {
        window.websim.runtime.whoami().then(user => setMyUsername(user.username));
        window.websim.getCreatedBy().then(creator => setCreatorUsername(creator.username));
    }, []);

    useEffect(() => {
        if (!myUsername || !creatorUsername || gameStates === undefined) return; 

        const latestGameState = gameStates.length > 0 ? gameStates[0] : null; 

        if (latestGameState) {
            if (
                !gameState || 
                gameState.id !== latestGameState.id ||
                gameState.status !== latestGameState.status ||
                gameState.targetImageUrl !== latestGameState.targetImageUrl ||
                gameState.score !== latestGameState.score ||
                JSON.stringify(gameState.contributors) !== JSON.stringify(latestGameState.contributors)
            ) {
                const validStatuses = ['loading', 'playing', 'scoring', 'finished'];
                if (!validStatuses.includes(latestGameState.status)) {
                    console.warn("Invalid game status found:", latestGameState.status, "Resetting to finished.");
                    setGameState({ ...latestGameState, status: 'finished' });
                } else {
                    console.log("Updating local gameState from DB:", latestGameState.id, latestGameState.status);
                    setGameState(latestGameState);
                }
            }
        } else if (myUsername === creatorUsername && !gameState) { 
            console.log("No existing game state found. Creator creating new game...");
            generateNewTargetImageAndStartGame();
        } else if (myUsername !== creatorUsername && !gameState) {
            console.log("Waiting for creator to start the game...");
        }
    }, [gameStates, myUsername, creatorUsername, gameState]);

    useEffect(() => {
        if (!gameState || !gameState.id || !myUsername || !strokes) return;

        const userStrokesInCurrentGame = strokes.filter(s => s.gameId === gameState.id && s.username === myUsername);
        const userHasDrawnInCurrentGame = userStrokesInCurrentGame.length > 0;
        if (hasDrawn !== userHasDrawnInCurrentGame) {
            setHasDrawn(userHasDrawnInCurrentGame);
        }
    }, [strokes, gameState?.id, myUsername, hasDrawn]); 

    useEffect(() => {
        const canvas = drawingCanvasRef.current;
        if (!canvas) return;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
            console.error("Failed to get 2D context for drawing canvas.");
            return;
        }

        ctx.clearRect(0, 0, canvas.width, canvas.height);

        if (gameState && gameState.id && strokes) {
            const gameStrokes = strokes.filter(s => s.gameId === gameState.id);
            gameStrokes.forEach(stroke => {
                if (stroke && Array.isArray(stroke.points) && stroke.color && typeof stroke.size === 'number') {
                    drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                } else {
                    console.warn("Skipping malformed stroke:", stroke);
                }
            });
        }

    }, [strokes, gameState?.id]); 

    useEffect(() => {
        const canvas = referenceCanvasRef.current;
        const ctx = canvas?.getContext('2d'); 
        const imageUrlToLoad = gameState?.targetImageUrl;

        if (!canvas || !ctx) {
            return;
        }

        if (!imageUrlToLoad) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            return;
        }

        const img = new Image();
        img.crossOrigin = "anonymous"; 

        img.onload = () => {
            const currentCanvas = referenceCanvasRef.current;
            const currentCtx = currentCanvas?.getContext('2d');
            const currentImageUrl = gameState?.targetImageUrl; 

            if (!currentCanvas || !currentCtx || currentImageUrl !== imageUrlToLoad) {
                console.warn("Conditions changed while reference image was loading. Aborting draw.");
                return;
            }
            try {
                currentCtx.clearRect(0, 0, currentCanvas.width, currentCanvas.height);
                currentCtx.drawImage(img, 0, 0, currentCanvas.width, currentCanvas.height);
            } catch (error) {
                console.error("Error drawing reference image:", error);
            }
        };

        img.onerror = (error) => {
            console.error(`Error loading reference image: ${imageUrlToLoad}`, error);
            const errorCanvas = referenceCanvasRef.current;
            const errorCtx = errorCanvas?.getContext('2d');
            if (errorCtx) errorCtx.clearRect(0, 0, errorCanvas.width, errorCanvas.height);
        };

        if (typeof imageUrlToLoad === 'string' && (imageUrlToLoad.startsWith('http') || imageUrlToLoad.startsWith('data:'))) {
            img.src = imageUrlToLoad;
        } else {
            console.error("Invalid targetImageUrl:", imageUrlToLoad);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }

        return () => {
            img.onload = null; 
            img.onerror = null;
            img.src = ''; 
        };
    }, [gameState?.targetImageUrl]); 

    const generateNewTargetImageAndStartGame = useCallback(async () => {
        console.log("Generating new target image...");

        const previousGameId = gameState?.id;
        const previousStrokes = previousGameId ? getStrokes().filter(s => s.gameId === previousGameId) : [];

        setGameState(prev => ({
            ...prev, 
            status: 'loading',
            score: null,
            contributors: {},
            targetImageUrl: null,
        }));

        try {
            const prompts = [
                "A red apple, cartoon style", "Smiling yellow sun, simple drawing", "Blue bird on branch, cartoon",
                "Simple green tree, child's drawing", "Cute cat face, cartoon", "Basic house shape, cartoon",
                "Happy cloud, simple lines", "Single flower, cartoon", "Pizza slice, cartoon", "Basic car, side view, cartoon",
                "A purple grape bunch, cartoon", "A silly orange monster, simple lines", "A slice of watermelon, cartoon",
                "A brown teddy bear, simple", "A yellow rubber duck, cartoon style"
            ];
            const randomPrompt = prompts[Math.floor(Math.random() * prompts.length)];
            console.log("Using prompt:", randomPrompt);

            const result = await window.websim.imageGen({ prompt: randomPrompt, width: 512, height: 512 });
            const newImageUrl = result.url;
            console.log("New target image URL:", newImageUrl);

            const newGameStateData = {
                targetImageUrl: newImageUrl,
                status: 'playing',
                score: null,
                contributors: {}
            };

            const createdGameState = await room.collection('gameState_v1').create(newGameStateData);
            console.log("New game started with ID:", createdGameState.id);

            setHasDrawn(false);
            console.log("Reset hasDrawn for new game");

            if (myUsername === creatorUsername && previousGameId) {
                console.log(`Creator ${myUsername} attempting cleanup for previous game ${previousGameId}...`);

                const deleteStrokePromises = previousStrokes.map(stroke =>
                    room.collection('stroke_v1').delete(stroke.id)
                        .catch(e => console.warn("Failed to delete old stroke:", stroke.id, e))
                );
                console.log(`Attempting deletion of ${deleteStrokePromises.length} strokes from previous game: ${previousGameId}`);
                await Promise.allSettled(deleteStrokePromises); 
                console.log(`Finished stroke deletion attempts for game ${previousGameId}`);

                try {
                    await room.collection('gameState_v1').delete(previousGameId);
                    console.log("Deleted previous game state:", previousGameId);
                } catch (e) {
                    console.warn("Could not delete previous game state:", previousGameId, e);
                }
            }
        } catch (error) {
            console.error("Error generating image or starting game:", error);
            setGameState(prev => {
                const previousFinishedGame = gameStates.find(g => g.id === previousGameId && g.status === 'finished');
                if (previousFinishedGame) {
                    console.log("Error during new game creation, reverting to previous finished state:", previousGameId);
                    return previousFinishedGame;
                } else {
                    console.log("Error during new game creation, no previous state to revert to. Setting state to null.");
                    return null; 
                }
            });
        }
    }, [myUsername, creatorUsername, gameState?.id, gameStates]); 

    const drawStrokeOnCanvas = (ctx, points, color, size) => {
        if (!ctx || !points || points.length < 1) return;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (points.length > 1) {
            for (let i = 1; i < points.length; i++) {
                if (points[i] && typeof points[i].x === 'number' && typeof points[i].y === 'number') {
                    ctx.lineTo(points[i].x, points[i].y);
                } else {
                    console.warn("Skipping invalid point in stroke:", points[i]);
                }
            }
            ctx.stroke();
        } else {
            ctx.fillStyle = color;
            ctx.arc(points[0].x, points[0].y, size / 2, 0, Math.PI * 2);
            ctx.fill();
        }
    };

    const startDrawing = useCallback((e) => {
        const currentStatus = gameState?.status;
        if (hasDrawn || currentStatus !== 'playing' || !drawingCanvasRef.current) return;

        e.preventDefault(); 

        const pos = getMousePos(drawingCanvasRef.current, e.nativeEvent);
        if (!pos) return;

        setIsDrawing(true);
        setLastPos(pos);
        currentStrokePoints.current = [pos]; 

        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            drawStrokeOnCanvas(ctx, [pos], brushColor, brushSize);
        }
    }, [hasDrawn, gameState?.status, brushColor, brushSize]); 


    const draw = useCallback((e) => {
        const currentStatus = gameState?.status;
        if (!isDrawing || hasDrawn || currentStatus !== 'playing' || !drawingCanvasRef.current || !lastPos) return;

        e.preventDefault(); 

        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        const pos = getMousePos(canvas, e.nativeEvent);
        if (!pos) return;

        if (ctx) {
            drawStrokeOnCanvas(ctx, [lastPos, pos], brushColor, brushSize);
        } else {
            console.warn("No context available during draw move");
            return; 
        }

        setLastPos(pos);
        currentStrokePoints.current.push(pos); 
    }, [isDrawing, hasDrawn, gameState?.status, lastPos, brushColor, brushSize]); 


    const stopDrawing = useCallback(async () => {
        const currentStatus = gameState?.status;
        if (!isDrawing || currentStatus !== 'playing' || !gameState || !gameState.id) {
            if (isDrawing) setIsDrawing(false); 
            currentStrokePoints.current = []; 
            setLastPos(null);
            return;
        }

        const pointsToSave = [...currentStrokePoints.current]; 

        setIsDrawing(false);
        setLastPos(null);
        currentStrokePoints.current = []; 

        if (pointsToSave.length < 1 || hasDrawn) {
            console.log("Stroke has no points or user already drew, not saving.");
            const canvas = drawingCanvasRef.current;
            const ctx = canvas?.getContext('2d');
            if (canvas && ctx && gameState && gameState.id) {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                const gameStrokes = getStrokes().filter(s => s.gameId === gameState.id);
                gameStrokes.forEach(stroke => {
                    if (stroke && Array.isArray(stroke.points) && stroke.color && typeof stroke.size === 'number') {
                        drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                    }
                });
            }
            return;
        }

        setHasDrawn(true);
        console.log("Optimistically set hasDrawn = true");

        const strokeData = {
            gameId: gameState.id, 
            points: pointsToSave,
            color: brushColor,
            size: brushSize,
        };

        console.log("Saving stroke with points:", pointsToSave.length, "for game:", gameState.id);

        try {
            const savedStroke = await room.collection('stroke_v1').create(strokeData);
            console.log("Stroke saved with ID:", savedStroke.id, "by user:", savedStroke.username);

            await new Promise(resolve => setTimeout(resolve, 150)); 

            const updatedStrokes = getStrokes(); 
            const currentGameStrokes = updatedStrokes.filter(s => s.gameId === gameState.id);
            const currentStrokeCount = currentGameStrokes.length;
            console.log(`Stroke count after save and delay: ${currentStrokeCount} / 10`);

            const latestGameState = getGameStates().find(g => g.id === gameState.id);
            if (!latestGameState || latestGameState.status !== 'playing') {
                console.warn(`Game state changed (status: ${latestGameState?.status}) before contributor/status update could be applied. Aborting update.`);
                return; 
            }

            const currentContributors = latestGameState.contributors || {}; 

            const updatedContributors = myUsername
                ? { ...currentContributors, [myUsername]: true }
                : currentContributors;

            if (currentStrokeCount >= 10) {
                console.log("Stroke limit reached. Updating game state to scoring...");
                await room.collection('gameState_v1').update(gameState.id, {
                    status: 'scoring',
                    contributors: updatedContributors
                });
            } else {
                console.log("Stroke limit not reached. Updating contributors.");
                await room.collection('gameState_v1').update(gameState.id, {
                    contributors: updatedContributors
                });
            }

        } catch (error) {
            console.error("Error saving stroke or updating game state:", error);
            setHasDrawn(false); 
            console.log("Reverted hasDrawn = false due to error");

            const canvas = drawingCanvasRef.current;
            const ctx = canvas?.getContext('2d');
            if (canvas && ctx && gameState && gameState.id) {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                const confirmedStrokes = getStrokes().filter(s => s.gameId === gameState.id); 
                confirmedStrokes.forEach(stroke => {
                    if (stroke && stroke.points && stroke.color && stroke.size) {
                        drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                    }
                });
                console.log("Redrew canvas after stroke save failure.");
            }
        }
    }, [isDrawing, gameState, brushColor, brushSize, myUsername, hasDrawn]); 


    useEffect(() => {
        if (gameState?.status === 'scoring' && myUsername === creatorUsername) {
            console.log("Game status is 'scoring', creator triggering score calculation.");
            scoreDrawing(); 
        } else if (gameState?.status === 'scoring') {
            console.log("Game status is 'scoring', waiting for creator to calculate score.");
        }
    }, [gameState?.status, myUsername, creatorUsername, scoreDrawing]); 


    const scoreDrawing = useCallback(async () => {
        const currentGame = getGameStates().find(g => g.id === gameState?.id);

        if (!drawingCanvasRef.current || !currentGame || currentGame.status !== 'scoring' || !currentGame.targetImageUrl) {
            console.warn("scoreDrawing called but conditions not met.", {
                hasCanvas: !!drawingCanvasRef.current,
                gameStateExists: !!currentGame,
                isScoring: currentGame?.status === 'scoring',
                hasImageUrl: !!currentGame?.targetImageUrl,
                gameId: gameState?.id 
            });
            return;
        }
        console.log("Starting scoring process for game:", currentGame.id);

        try {
            const drawingCanvas = drawingCanvasRef.current;
            if (drawingCanvas.width === 0 || drawingCanvas.height === 0) {
                await new Promise(resolve => setTimeout(resolve, 50));
                if (drawingCanvas.width === 0 || drawingCanvas.height === 0) {
                    throw new Error(`Canvas has zero dimensions (${drawingCanvas.width}x${drawingCanvas.height}). Cannot create data URL.`);
                }
            }

            const ctx = drawingCanvas.getContext('2d');
            if (!ctx) throw new Error("Could not get drawing context for scoring.");
            ctx.clearRect(0, 0, drawingCanvas.width, drawingCanvas.height);
            const finalStrokes = getStrokes().filter(s => s.gameId === currentGame.id); 
            finalStrokes.forEach(stroke => {
                if (stroke && stroke.points && stroke.color && stroke.size) {
                    drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                }
            });
            console.log(`Redrew ${finalStrokes.length} strokes before scoring.`);

            const drawingDataUrl = drawingCanvas.toDataURL('image/png');
            if (!drawingDataUrl || drawingDataUrl === 'data:,') {
                throw new Error("Failed to get valid data URL from drawing canvas.");
            }

            console.log("Sending images to LLM for comparison...");
            const completion = await window.websim.chat.completions.create({
                messages: [
                    {
                        role: "system",
                        content: `Compare the reference image (first) and the collaborative drawing (second, 10 strokes). Evaluate the similarity based on shapes, colors, placement, and overall composition. Provide a score from 0 (no similarity) to 100 (perfect copy). Respond ONLY with valid JSON containing the score: {"score": number}`
                    },
                    {
                        role: "user",
                        content: [
                            { type: "text", text: "Reference Image:" },
                            { type: "image_url", image_url: { url: currentGame.targetImageUrl } },
                            { type: "text", text: "Collaborative Drawing:" },
                            { type: "image_url", image_url: { url: drawingDataUrl } },
                        ],
                    },
                ],
                json: true, 
            });

            let score = 0; 
            try {
                const result = JSON.parse(completion.content);
                if (typeof result.score === 'number' && result.score >= 0 && result.score <= 100) {
                    score = Math.round(result.score);
                    console.log("LLM Score received:", score);
                } else {
                    console.warn("LLM returned invalid score format or value:", result);
                    throw new Error("Invalid score format or value from LLM"); 
                }
            } catch (parseError) {
                console.error("Error parsing LLM response or invalid score:", parseError, "Raw content:", completion.content);
                score = 0; 
            }

            const latestGameStateCheck = getGameStates().find(g => g.id === currentGame.id);
            if (latestGameStateCheck?.status === 'scoring') {
                await room.collection('gameState_v1').update(currentGame.id, {
                    score: score,
                    status: 'finished'
                });
                console.log("Game state updated to 'finished' with score:", score);
            } else {
                console.warn(`Game state was not 'scoring' (it was ${latestGameStateCheck?.status}) when trying to update score. Aborting score update.`);
            }

        } catch (error) {
            console.error("Error during scoring:", error);
            try {
                const currentGameStateCheck = getGameStates().find(g => g.id === gameState?.id); 
                if (currentGameStateCheck && currentGameStateCheck.status === 'scoring') {
                    await room.collection('gameState_v1').update(gameState.id, { status: 'finished', score: null }); 
                    console.warn("Scoring failed, game set to 'finished' with null score.");
                } else {
                    console.warn(`Scoring failed, but game state was not 'scoring' (it was ${currentGameStateCheck?.status}). No status change made.`);
                }
            } catch (updateError) {
                console.error("Failed to update game status after scoring error:", updateError);
            }
        }
    }, [gameState?.id, myUsername, creatorUsername]); 


    const getMousePos = (canvas, evt) => {
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();

        let clientX, clientY;
        if (evt.touches && evt.touches.length > 0) {
            clientX = evt.touches[0].clientX;
            clientY = evt.touches[0].clientY;
        } else if (evt.changedTouches && evt.changedTouches.length > 0) { 
            clientX = evt.changedTouches[0].clientX;
            clientY = evt.changedTouches[0].clientY;
        } else {
            clientX = evt.clientX;
            clientY = evt.clientY;
        }


        if (typeof clientX !== 'number' || typeof clientY !== 'number') {
            console.warn("Could not get valid client coordinates from event", evt);
            return null;
        }

        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;

        const x = Math.max(0, Math.min(canvas.width, (clientX - rect.left) * scaleX));
        const y = Math.max(0, Math.min(canvas.height, (clientY - rect.top) * scaleY));

        return { x, y };
    };

    useEffect(() => {
        const canvas = drawingCanvasRef.current;
        if (!canvas) return;

        const handleStart = (e) => startDrawing(e);
        const handleMove = (e) => draw(e);
        const handleEnd = (e) => stopDrawing(); 
        const handleCancel = (e) => {
            e.preventDefault(); 
            console.log("Touch cancelled/interrupted");
            stopDrawing(); 
        }
        const handleLeave = (e) => {
            if (isDrawing) {
                console.log("Mouse left canvas while drawing");
                stopDrawing(); 
            }
        }

        const options = { passive: false };

        canvas.addEventListener('mousedown', handleStart, options);
        canvas.addEventListener('mousemove', handleMove, options);
        canvas.addEventListener('mouseup', handleEnd, options); 
        canvas.addEventListener('mouseleave', handleLeave, options); 

        canvas.addEventListener('touchstart', handleStart, options);
        canvas.addEventListener('touchmove', handleMove, options);
        canvas.addEventListener('touchend', handleEnd, options);
        canvas.addEventListener('touchcancel', handleCancel, options);

        return () => {
            canvas.removeEventListener('mousedown', handleStart, options);
            canvas.removeEventListener('mousemove', handleMove, options);
            canvas.removeEventListener('mouseup', handleEnd, options);
            canvas.removeEventListener('mouseleave', handleLeave, options);

            canvas.removeEventListener('touchstart', handleStart, options);
            canvas.removeEventListener('touchmove', handleMove, options);
            canvas.removeEventListener('touchend', handleEnd, options);
            canvas.removeEventListener('touchcancel', handleCancel, options);
        };
    }, [startDrawing, draw, stopDrawing, isDrawing]);

    const handleNewGameClick = () => {
        const currentStatus = gameState?.status;
        console.log("New Game button clicked. Current status:", currentStatus);
        const canClickNewGame = myUsername === creatorUsername &&
                                (!currentStatus || currentStatus === 'finished') &&
                                gameState?.status !== 'loading';

        if (canClickNewGame) {
            console.log("Creator clicking New Game. Generating...");
            generateNewTargetImageAndStartGame();
        } else {
            console.log("New Game click ignored. Conditions not met.", {
                isCreator: myUsername === creatorUsername,
                currentStatus: gameState?.status 
            });
        }
    }

    const isCreator = myUsername === creatorUsername;
    const isLoadingInitialState = !gameState && myUsername && creatorUsername && !isCreator; 
    const isGameLoading = gameState?.status === 'loading'; 
    const isGamePlaying = gameState?.status === 'playing';
    const isScoring = gameState?.status === 'scoring';
    const isGameOver = gameState?.status === 'finished';

    const canDraw = isGamePlaying && !hasDrawn && !isDrawing; 
    const hasAlreadyDrawn = isGamePlaying && hasDrawn; 
    const canStartNewGame = isCreator && (!gameState || isGameOver) && !isGameLoading;
    const showWaitingForCreatorNewGame = isGameOver && !isCreator; 

    const currentStrokeCount = gameState?.id ? getStrokes().filter(s => s.gameId === gameState.id).length : 0;

    return (
        <div className="flex flex-col items-center p-4 max-w-3xl mx-auto">
            <h1 className="text-3xl font-bold mb-2 text-gray-800">Collaborative Image Copy</h1>
            <p className="text-sm text-gray-600 mb-4 text-center">Goal: Copy the target image. Each user adds one stroke. 10 strokes total.</p>

            {isLoadingInitialState && <p className="text-xl text-gray-600 my-10">Waiting for {creatorUsername || 'host'} to start the first round...</p>}
            {isGameLoading && <p className="text-xl text-blue-600 my-10 animate-pulse">Starting new round, generating image...</p>}

            {gameState && !isLoadingInitialState && (
                <>
                    <div className="text-center mb-3 p-3 bg-gray-100 rounded-md shadow-sm w-full max-w-md">
                        {isGamePlaying && <p className="text-lg font-medium text-gray-700">Strokes: {Math.min(currentStrokeCount, 10)} / 10</p>}
                        {isScoring && <p className="text-lg font-semibold text-blue-600 animate-pulse">Comparing images, calculating score...</p>}
                        {isGameOver && <p className="text-lg font-medium text-green-600">Round Over!</p>}
                        {isGameLoading && <p className="text-lg font-medium text-blue-600 animate-pulse">Loading...</p>} 
                    </div>

                    {isGameOver && (
                        <div className="text-center mb-4 p-6 bg-green-50 border border-green-300 rounded-lg shadow-md w-full max-w-md">
                            <p className="text-3xl font-semibold my-2">
                                Score: {gameState.score !== null ? gameState.score : <span className="text-red-500">Calculation Error</span>}
                            </p>
                            <p className="mt-3 text-md text-gray-600">Contributors:</p>
                            <div className="flex flex-wrap justify-center gap-2 mt-1">
                                {Object.keys(gameState.contributors || {}).length > 0 ? (
                                    Object.keys(gameState.contributors).map(username => (
                                        <span key={username} className="inline-flex items-center bg-gray-200 rounded-full px-3 py-1 text-sm font-medium text-gray-700 whitespace-nowrap">
                                            <img src={`https://images.websim.ai/avatar/${username}`} alt={username} className="w-4 h-4 rounded-full mr-1.5" loading="lazy" onError={(e) => e.target.style.display='none'} />
                                            {username}
                                        </span>
                                    ))
                                ) : (
                                    <span className="text-gray-500 italic">No contributions recorded.</span>
                                )}
                            </div>

                            {canStartNewGame && (
                                <button
                                    onClick={handleNewGameClick}
                                    className="mt-6 px-6 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-opacity-50 transition duration-150 ease-in-out disabled:opacity-50 disabled:cursor-not-allowed"
                                    disabled={isGameLoading} 
                                >
                                    Start New Round
                                </button>
                            )}
                            {showWaitingForCreatorNewGame && (
                                <p className="mt-6 text-gray-500">Waiting for {creatorUsername || 'host'} to start a new round.</p>
                            )}
                        </div>
                    )}

                    {!isGameLoading && (
                        <div className={`canvas-container bg-white shadow-lg rounded-md overflow-hidden border ${isGameOver ? 'border-4 border-green-500' : 'border-gray-300'}`}>
                            <canvas
                                ref={referenceCanvasRef}
                                width="512" height="512"
                                style={{
                                    opacity: (isGamePlaying || isScoring) ? 0.15 : 1,
                                    zIndex: 1, 
                                    pointerEvents: 'none',
                                }}
                            ></canvas>

                            <canvas
                                ref={drawingCanvasRef}
                                width="512" height="512"
                                className={`${canDraw ? 'cursor-crosshair' : (isGamePlaying ? 'cursor-not-allowed' : '')}`} 
                                style={{
                                    zIndex: 2, 
                                    touchAction: 'none', 
                                    backgroundColor: 'transparent', 
                                }}
                            ></canvas>
                        </div>
                    )}


                    {isGamePlaying && (
                        <div className="controls mt-4 p-4 bg-gray-100 rounded-lg shadow flex flex-wrap items-center justify-center gap-4 md:gap-6 w-full max-w-md">
                            <div className="flex items-center space-x-2">
                                <label htmlFor="brushColor" className="text-sm font-medium text-gray-700">Color:</label>
                                <input
                                    type="color" id="brushColor"
                                    value={brushColor} onChange={(e) => setBrushColor(e.target.value)}
                                    disabled={!canDraw || isDrawing} 
                                    className="w-8 h-8 p-0 border-none rounded-md cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 appearance-none"
                                    title={canDraw ? "Select brush color" : "Cannot change color now"}
                                />
                            </div>
                            <div className="flex items-center space-x-2 flex-grow min-w-[150px]">
                                <label htmlFor="brushSize" className="text-sm font-medium text-gray-700">Size:</label>
                                <input
                                    type="range" id="brushSize"
                                    min="1" max="30" step="1"
                                    value={brushSize} onChange={(e) => setBrushSize(parseInt(e.target.value, 10))}
                                    disabled={!canDraw || isDrawing} 
                                    className="w-full h-2 bg-gray-300 rounded-lg appearance-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-opacity-50"
                                    title={canDraw ? "Select brush size" : "Cannot change size now"}
                                />
                                <span className="text-sm font-medium text-gray-700 w-8 text-right">{brushSize}px</span>
                            </div>
                        </div>
                    )}

                    <div className="mt-3 text-center h-6"> 
                        {canDraw && <p className="text-green-600 font-semibold text-lg animate-pulse">Your turn to draw!</p>}
                        {hasAlreadyDrawn && <p className="text-blue-600 text-lg">You've added your stroke! Waiting for others...</p>}
                        {isGamePlaying && !canDraw && !hasAlreadyDrawn && currentStrokeCount < 10 && <p className="text-gray-500 text-lg">Waiting for other players...</p>}
                        {isGamePlaying && currentStrokeCount >= 10 && !isScoring && <p className="text-gray-500 text-lg">Stroke limit reached. Preparing score...</p>}
                    </div>

                </>
            )}
        </div>
    );
};

const container = document.getElementById('root');
const root = ReactDOM.createRoot(container);
root.render(
    <App />
);