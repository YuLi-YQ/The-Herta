import { initializeMotion } from "./lib/motion.js";
import { initializeAppearance } from "./lib/appearance.js";
import "./styles/tokens.css";
import "./styles/reference-ux.css";
import "./styles/atelier-baseline.css";

initializeAppearance();
initializeMotion();
void import("./boot.js");
import "./styles/round-two.css";

import "./styles/observatory.css";
import "./styles/conversation.css";
import "./styles/messages.css";
import "./styles/interaction.css";
import "./styles/display-font.css";

import "./styles/motion.css";
