const { useState, useEffect, useRef, useSyncExternalStore } = React;

// Initialize WebsimSocket
const room = new WebsimSocket();

const App = () => {
    const [gameState, setGameState] = useState(null); // { targetImageUrl, strokes: [], score, status: 'playing' | 'scoring' | 'finished' }
    const [brushColor, setBrushColor] = useState('#000000');
    const [brushSize, setBrushSize] = useState(5);
    const [hasDrawn, setHasDrawn] = useState(false);
    const [myUsername, setMyUsername] = useState(null);
    const [creatorUsername, setCreatorUsername] = useState(null);
    const drawingCanvasRef = useRef(null);
    const referenceCanvasRef = useRef(null);
    const [isDrawing, setIsDrawing] = useState(false);
    const [lastPos, setLastPos] = useState(null);

    // --- Database synchronization ---
    const gameStates = useSyncExternalStore(
        room.collection('gameState_v1').subscribe,
        room.collection('gameState_v1').getList
    );
    const strokes = useSyncExternalStore(
        room.collection('stroke_v1').subscribe,
        room.collection('stroke_v1').getList
    );

    useEffect(() => {
        websim.runtime.whoami().then(user => setMyUsername(user.username));
        websim.getCreatedBy().then(creator => setCreatorUsername(creator.username));
    }, []);

    // Get the latest game state or create one if none exists and user is the creator
    useEffect(() => {
        if (!myUsername || !creatorUsername) return; // Wait for usernames

        const latestGameState = gameStates.length > 0 ? gameStates[0] : null; // getList returns newest first

        if (latestGameState) {
            setGameState(latestGameState);
        } else if (myUsername === creatorUsername) {
            // Only the creator can start a new game
            console.log("Creating new game state...");
            generateNewTargetImageAndStartGame();
        } else {
            console.log("Waiting for creator to start the game...");
            // Non-creators wait
        }
    }, [gameStates, myUsername, creatorUsername]);


    // Update local 'hasDrawn' state based on strokes and current game
    useEffect(() => {
        if (!gameState || !myUsername) return;
        const userStrokesInCurrentGame = strokes.filter(s => s.gameId === gameState.id && s.username === myUsername);
        setHasDrawn(userStrokesInCurrentGame.length > 0);
    }, [strokes, gameState, myUsername]);


    // Draw strokes from database onto canvas
    useEffect(() => {
        if (!drawingCanvasRef.current || !gameState) return;
        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height); // Clear canvas

        // Filter strokes for the current game
        const gameStrokes = strokes.filter(s => s.gameId === gameState.id);

        gameStrokes.forEach(stroke => {
            drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
        });

    }, [strokes, gameState]); // Redraw when strokes or game state changes

    // Draw reference image
     useEffect(() => {
        if (!referenceCanvasRef.current || !gameState || !gameState.targetImageUrl) return;
        const canvas = referenceCanvasRef.current;
        const ctx = canvas.getContext('2d');
        const img = new Image();
        img.crossOrigin = "anonymous"; // Important for canvas operations if image is from another domain
        img.onload = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        };
        img.onerror = (e) => console.error("Error loading reference image:", e);
        img.src = gameState.targetImageUrl;
    }, [gameState?.targetImageUrl]); // Redraw only when target image URL changes


    const generateNewTargetImageAndStartGame = async () => {
        console.log("Generating new target image...");
        try {
            const result = await websim.imageGen({
                prompt: "A simple, recognizable object or animal, cartoon style", // Example prompt
                width: 512,
                height: 512,
            });
            const newImageUrl = result.url;
            console.log("New target image URL:", newImageUrl);

            // Delete old strokes (optional, keeps DB cleaner)
            // Consider potential race conditions if multiple users try this
             if (myUsername === creatorUsername) {
                 const oldStrokes = room.collection('stroke_v1').getList();
                 for (const stroke of oldStrokes) {
                    // No await needed, fire and forget, best effort
                    room.collection('stroke_v1').delete(stroke.id).catch(e => console.warn("Could not delete old stroke:", e));
                 }
             }


            const newGameState = {
                targetImageUrl: newImageUrl,
                strokeCount: 0,
                status: 'playing', // playing, scoring, finished
                score: null, // Will be set after scoring
                contributors: {} // { username: true }
            };

            // Delete old game state if exists
             if (gameState) {
                 await room.collection('gameState_v1').delete(gameState.id).catch(e => console.warn("Could not delete old game state:", e));
             }

            // Create the new game state
            const createdGameState = await room.collection('gameState_v1').create(newGameState);
            setGameState(createdGameState); // Update local state immediately
            setHasDrawn(false); // Reset drawing status for the new game
            console.log("New game started with ID:", createdGameState.id);

        } catch (error) {
            console.error("Error generating image or starting game:", error);
            // Handle error appropriately, maybe retry or show a message
        }
    };

    const drawStrokeOnCanvas = (ctx, points, color, size) => {
        if (!points || points.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (let i = 1; i < points.length; i++) {
            ctx.lineTo(points[i].x, points[i].y);
        }
        ctx.stroke();
    };

    const startDrawing = (e) => {
         if (hasDrawn || gameState?.status !== 'playing') return;
        const pos = getMousePos(drawingCanvasRef.current, e);
        setIsDrawing(true);
        setLastPos(pos);
        currentStrokePoints.current = [pos]; // Start new stroke points array
    };

    const draw = (e) => {
        if (!isDrawing || hasDrawn || gameState?.status !== 'playing') return;
        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        const pos = getMousePos(canvas, e);

        // Draw locally immediately for responsiveness
        drawStrokeOnCanvas(ctx, [lastPos, pos], brushColor, brushSize);

        setLastPos(pos);
        currentStrokePoints.current.push(pos); // Add point to current stroke
    };

     const currentStrokePoints = useRef([]); // Store points for the current stroke


    const stopDrawing = async () => {
        if (!isDrawing || hasDrawn || gameState?.status !== 'playing') return;
        setIsDrawing(false);
        setLastPos(null);

        if (currentStrokePoints.current.length < 2) {
            console.log("Stroke too short, not saving.");
            // Maybe redraw the canvas from DB state to remove the single dot? Or just ignore.
             const canvas = drawingCanvasRef.current;
             const ctx = canvas.getContext('2d');
             ctx.clearRect(0, 0, canvas.width, canvas.height); // Clear canvas
             const gameStrokes = strokes.filter(s => s.gameId === gameState.id);
             gameStrokes.forEach(stroke => {
                drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
            });
            currentStrokePoints.current = []; // Reset stroke points
            return; // Don't save if not enough points
        }


        setHasDrawn(true); // Prevent further drawing in this round

        const strokeData = {
            gameId: gameState.id,
            points: currentStrokePoints.current,
            color: brushColor,
            size: brushSize,
        };

         console.log("Saving stroke:", strokeData);


        try {
            // Persist the stroke
            await room.collection('stroke_v1').create(strokeData);

            // Update game state: increment stroke count and add contributor
            const updatedContributors = { ...gameState.contributors, [myUsername]: true };
            const newStrokeCount = gameState.strokeCount + 1;


            console.log("Stroke count:", newStrokeCount)


            if (newStrokeCount >= 10) { // Check if this stroke reaches the limit (e.g., 100)
                console.log("Stroke limit reached. Initiating scoring...");
                 await room.collection('gameState_v1').update(gameState.id, {
                    strokeCount: newStrokeCount,
                    status: 'scoring',
                    contributors: updatedContributors
                });
                // Trigger scoring process
                scoreDrawing();
            } else {
                 console.log("Updating game state stroke count")
                // Just update stroke count and contributors
                await room.collection('gameState_v1').update(gameState.id, {
                    strokeCount: newStrokeCount,
                     contributors: updatedContributors
                });
            }
        } catch (error) {
            console.error("Error saving stroke or updating game state:", error);
            setHasDrawn(false); // Allow drawing again if save failed
            // Optionally: Remove the locally drawn stroke if saving failed
             const canvas = drawingCanvasRef.current;
             const ctx = canvas.getContext('2d');
             ctx.clearRect(0, 0, canvas.width, canvas.height); // Clear canvas
             const gameStrokes = strokes.filter(s => s.gameId === gameState.id);
             gameStrokes.forEach(stroke => {
                drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
            });
        } finally {
             currentStrokePoints.current = []; // Reset stroke points for safety
        }

    };


     const scoreDrawing = async () => {
        if (!drawingCanvasRef.current || !gameState || gameState.status !== 'scoring') return;
         console.log("Starting scoring process...");


        try {
            const drawingCanvas = drawingCanvasRef.current;
            const drawingDataUrl = drawingCanvas.toDataURL(); // Get user drawing as data URL

            console.log("Sending images to LLM for comparison...");


             // Use LLM to compare images
            const completion = await websim.chat.completions.create({
                messages: [
                     {
                        role: "system",
                        content: `Compare the two images. The first is the target image, the second is a user's collaborative drawing attempting to copy the first. Provide a similarity score between 0 (no similarity) and 100 (identical). Respond ONLY with a JSON object containing the score: {"score": number}`
                    },
                    {
                        role: "user",
                        content: [
                            { type: "text", text: "Target Image:" },
                            { type: "image_url", image_url: { url: gameState.targetImageUrl } },
                             { type: "text", text: "User Drawing:" },
                            { type: "image_url", image_url: { url: drawingDataUrl } },
                        ],
                    },
                ],
                json: true, // Expect JSON output
            });

            const result = JSON.parse(completion.content);
            const score = result.score;
             console.log("LLM Score:", score);


            // Update game state with the score and set status to finished
            await room.collection('gameState_v1').update(gameState.id, {
                score: score,
                status: 'finished'
            });
             console.log("Game state updated with score.");


             // Award points (example: distribute score among contributors)
             // This part needs a strategy for point distribution.
             // Simplest: give everyone the score. More complex: based on contribution?
             // For now, let's just update the game state score. Actual player scores would need a separate collection.


        } catch (error) {
            console.error("Error during scoring:", error);
            // Revert status if scoring failed? Or allow retry?
            try {
                await room.collection('gameState_v1').update(gameState.id, { status: 'playing' }); // Revert status on error
                 console.warn("Scoring failed, reverting game status to 'playing'");
            } catch (updateError) {
                console.error("Failed to revert game status after scoring error:", updateError);
            }
        }
    };

    const getMousePos = (canvas, evt) => {
        const rect = canvas.getBoundingClientRect();
        // Handle both mouse and touch events
        const clientX = evt.clientX || (evt.touches && evt.touches[0].clientX);
        const clientY = evt.clientY || (evt.touches && evt.touches[0].clientY);
        return {
            x: clientX - rect.left,
            y: clientY - rect.top
        };
    };

    // Event listeners setup
    useEffect(() => {
        const canvas = drawingCanvasRef.current;
        if (!canvas) return;

        // Prevent default touch behavior like scrolling
        const preventDefault = (e) => e.preventDefault();
        canvas.addEventListener('touchstart', preventDefault, { passive: false });
        canvas.addEventListener('touchmove', preventDefault, { passive: false });


        // Mouse events
        canvas.addEventListener('mousedown', startDrawing);
        canvas.addEventListener('mousemove', draw);
        canvas.addEventListener('mouseup', stopDrawing);
        canvas.addEventListener('mouseleave', stopDrawing); // Stop drawing if mouse leaves canvas

         // Touch events
        canvas.addEventListener('touchstart', startDrawing);
        canvas.addEventListener('touchmove', draw);
        canvas.addEventListener('touchend', stopDrawing);
        canvas.addEventListener('touchcancel', stopDrawing);


        return () => {
            // Cleanup listeners
             canvas.removeEventListener('touchstart', preventDefault);
             canvas.removeEventListener('touchmove', preventDefault);

            canvas.removeEventListener('mousedown', startDrawing);
            canvas.removeEventListener('mousemove', draw);
            canvas.removeEventListener('mouseup', stopDrawing);
            canvas.removeEventListener('mouseleave', stopDrawing);

            canvas.removeEventListener('touchstart', startDrawing);
            canvas.removeEventListener('touchmove', draw);
            canvas.removeEventListener('touchend', stopDrawing);
            canvas.removeEventListener('touchcancel', stopDrawing);
        };
    }, [isDrawing, hasDrawn, gameState, brushColor, brushSize, lastPos]); // Re-attach if state influencing drawing changes


    const handleNewGameClick = () => {
         if (myUsername === creatorUsername && (gameState?.status === 'finished' || !gameState)) {
             generateNewTargetImageAndStartGame();
         }
    }

     const canDraw = gameState?.status === 'playing' && !hasDrawn;
     const isGameOver = gameState?.status === 'finished';
     const isScoring = gameState?.status === 'scoring';


    return (
        <div className="flex flex-col items-center">
            <h1 className="text-3xl font-bold mb-4">Collaborative Image Guesser</h1>

             {!gameState && myUsername !== creatorUsername && (
                 <p className="text-xl text-gray-600">Waiting for the host ({creatorUsername || '...'}) to start the game...</p>
            )}

            {gameState && (
                 <>
                    <p className="text-lg mb-2">Strokes: {gameState.strokeCount} / 10</p>
                     {isScoring && <p className="text-xl font-semibold text-blue-600 animate-pulse">Scoring in progress...</p>}
                     {isGameOver && (
                        <div className="text-center mb-4 p-4 bg-green-100 border border-green-400 rounded">
                             <p className="text-2xl font-bold text-green-700">Game Over!</p>
                            <p className="text-xl">Final Score: {gameState.score !== null ? gameState.score : 'Calculating...'}</p>
                              <p className="mt-2 text-md text-gray-700">Contributors: {Object.keys(gameState.contributors || {}).join(', ')}</p>

                            {myUsername === creatorUsername && (
                                 <button
                                    onClick={handleNewGameClick}
                                    className="mt-4 px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-700"
                                >
                                    Start New Game
                                </button>
                            )}
                         </div>
                     )}

                     <div className="canvas-container bg-white shadow-lg">
                         {/* Reference Image Canvas (shown during game over or for debugging) */}
                          <canvas
                            ref={referenceCanvasRef}
                            width="512"
                            height="512"
                             style={{ opacity: isGameOver ? 1 : 0.2, zIndex: 1 }} // Show clearly when game is over
                          ></canvas>
                         {/* Drawing Canvas */}
                         <canvas
                            ref={drawingCanvasRef}
                            width="512"
                            height="512"
                            className={`border ${canDraw ? 'cursor-crosshair' : 'cursor-not-allowed'}`}
                            style={{ zIndex: 2, touchAction: 'none' }} // touchAction none is important for mobile
                         ></canvas>
                    </div>

                    <div className="controls mt-4 flex items-center justify-center space-x-4">
                         <label htmlFor="brushColor">Color:</label>
                        <input
                            type="color"
                            id="brushColor"
                            value={brushColor}
                            onChange={(e) => setBrushColor(e.target.value)}
                            disabled={!canDraw}
                            className="w-10 h-10 p-0 border-none cursor-pointer disabled:cursor-not-allowed"
                        />
                        <label htmlFor="brushSize">Size:</label>
                        <input
                            type="range"
                            id="brushSize"
                            min="1"
                            max="20"
                            value={brushSize}
                            onChange={(e) => setBrushSize(parseInt(e.target.value, 10))}
                            disabled={!canDraw}
                             className="cursor-pointer disabled:cursor-not-allowed"
                        />
                        <span>{brushSize}px</span>
                     </div>
                    {gameState.status === 'playing' && !hasDrawn && <p className="text-green-600 mt-2">Your turn to draw!</p>}
                    {gameState.status === 'playing' && hasDrawn && <p className="text-red-600 mt-2">You have already drawn in this round. Wait for others.</p>}
                 </>
            )}

        </div>
    );
};

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);

