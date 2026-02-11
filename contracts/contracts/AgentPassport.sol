// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";

contract AgentPassport is ERC721URIStorage, Ownable {
    uint256 private _nextTokenId = 1;

    mapping(uint256 => string) private _agentIdByToken;
    mapping(bytes32 => uint256) private _tokenIdByAgentHash;

    event AgentPassportMinted(
        uint256 indexed tokenId,
        address indexed to,
        string agentId,
        string tokenURI
    );

    constructor() ERC721("Agent Passport", "APASS") Ownable(msg.sender) {}

    function mint(
        address to,
        string calldata agentId,
        string calldata tokenURI
    ) external onlyOwner returns (uint256 tokenId) {
        require(to != address(0), "invalid to");
        require(bytes(agentId).length > 0, "agentId empty");
        bytes32 agentHash = keccak256(bytes(agentId));
        require(_tokenIdByAgentHash[agentHash] == 0, "agentId already minted");

        tokenId = _nextTokenId++;
        _safeMint(to, tokenId);
        _setTokenURI(tokenId, tokenURI);

        _agentIdByToken[tokenId] = agentId;
        _tokenIdByAgentHash[agentHash] = tokenId;

        emit AgentPassportMinted(tokenId, to, agentId, tokenURI);
    }

    function agentIdOf(uint256 tokenId) external view returns (string memory) {
        string memory agentId = _agentIdByToken[tokenId];
        require(bytes(agentId).length > 0, "agentId not found");
        return agentId;
    }

    function tokenIdOfAgentId(string calldata agentId) external view returns (uint256) {
        return _tokenIdByAgentHash[keccak256(bytes(agentId))];
    }

    function setTokenURI(uint256 tokenId, string calldata tokenURI) external onlyOwner {
        _setTokenURI(tokenId, tokenURI);
    }
}
