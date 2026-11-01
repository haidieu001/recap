"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.findFreePort = findFreePort;
exports.generateToken = generateToken;
const node_net_1 = __importDefault(require("node:net"));
const node_crypto_1 = __importDefault(require("node:crypto"));
/**
 * Finds an available TCP port starting from the given port number.
 */
async function findFreePort(startPort) {
    return new Promise((resolve, reject) => {
        const checkPort = (port) => {
            const server = node_net_1.default.createServer();
            server.unref();
            server.on("error", (err) => {
                if (err.code === "EADDRINUSE") {
                    checkPort(port + 1);
                }
                else {
                    reject(err);
                }
            });
            server.listen(port, "127.0.0.1", () => {
                server.close(() => {
                    resolve(port);
                });
            });
        };
        checkPort(startPort);
    });
}
/**
 * Generates a random secure token for API authentication.
 */
function generateToken() {
    return node_crypto_1.default.randomBytes(32).toString("hex");
}
