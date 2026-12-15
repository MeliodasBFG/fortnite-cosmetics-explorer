using System.Numerics;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using CUE4Parse.Compression;
using CUE4Parse.Encryption.Aes;
using CUE4Parse.FileProvider;
using CUE4Parse.MappingsProvider.Usmap;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Animation;
using CUE4Parse.UE4.Assets.Exports.Material;
using CUE4Parse.UE4.Assets.Exports.SkeletalMesh;
using CUE4Parse.UE4.Assets.Exports.Sound;
using CUE4Parse.UE4.Assets.Exports.Sound.Node;
using CUE4Parse.UE4.Assets.Exports.StaticMesh;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Assets.Objects;
using CUE4Parse.UE4.IO;
using CUE4Parse.UE4.Objects.Core.i18N;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.Core.Misc;
using CUE4Parse.UE4.Objects.Engine;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse.UE4.Versions;
using CUE4Parse_Conversion;
using CUE4Parse_Conversion.Animations;
using CUE4Parse_Conversion.Dto;
using CUE4Parse_Conversion.Formats.Materials;
using CUE4Parse_Conversion.Options;
using CUE4Parse_Conversion.Sounds;
using CUE4Parse_Conversion.Textures;
using CUE4Parse_Conversion.Writers.ActorX.Structs.Animations;
using CUE4Parse_Conversion.Writers.Gltf;
using SharpGLTF.Geometry;
using SharpGLTF.Geometry.VertexTypes;
using SharpGLTF.Materials;
using SharpGLTF.Scenes;
using SharpGLTF.Schema2;

namespace Cue4ParseBridge;

using VERTEX = VertexPositionNormalTangent;

public sealed record DynamicKeyDto(
    [property: JsonPropertyName("pakFilename")] string? PakFilename,
    [property: JsonPropertyName("pakGuid")] string PakGuid,
    [property: JsonPropertyName("key")] string Key
);

public sealed record BridgeRequest(
    [property: JsonPropertyName("command")] string Command,
    [property: JsonPropertyName("paksDir")] string PaksDir,
    [property: JsonPropertyName("probeFile")] string? ProbeFile,
    [property: JsonPropertyName("gameVersion")] string GameVersion,
    [property: JsonPropertyName("mainKey")] string MainKey,
    [property: JsonPropertyName("dynamicKeys")] List<DynamicKeyDto>? DynamicKeys,
    [property: JsonPropertyName("usmapPath")] string? UsmapPath,
    [property: JsonPropertyName("assetPath")] string? AssetPath,
    [property: JsonPropertyName("outputDir")] string? OutputDir,
    [property: JsonPropertyName("variantTags")] List<string>? VariantTags
);

public sealed record CosmeticAssetDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("assetPath")] string AssetPath,
    [property: JsonPropertyName("className")] string ClassName,
    [property: JsonPropertyName("displayName")] string? DisplayName,
    [property: JsonPropertyName("description")] string? Description,
    [property: JsonPropertyName("typeValue")] string TypeValue,
    [property: JsonPropertyName("rarityValue")] string RarityValue,
    [property: JsonPropertyName("seriesBackend")] string? SeriesBackend,
    [property: JsonPropertyName("setBackend")] string? SetBackend,
    [property: JsonPropertyName("meshAssetPath")] string? MeshAssetPath,
    [property: JsonPropertyName("hasMeshAsset")] bool HasMeshAsset
);

public sealed record VariantOptionDto(
    [property: JsonPropertyName("tag")] string Tag,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("isDefault")] bool IsDefault
);

public sealed record VariantChannelDto(
    [property: JsonPropertyName("channel")] string Channel,
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("options")] List<VariantOptionDto> Options
);

internal sealed record MaterialParamPatch(
    Dictionary<string, Vector4> ColorParams,
    Dictionary<string, UTexture2D> TextureParams,
    Dictionary<string, float> FloatParams
);

internal sealed class VariantApplicationState
{
    public Dictionary<string, UMaterialInterface> MaterialSwapsByPath { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, UMaterialInterface> MaterialSwapsByName { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, MaterialParamPatch> ParamPatchesByPath { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, MaterialParamPatch> ParamPatchesByName { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, UObject> MeshSwapsByPath { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, UObject> MeshSwapsByName { get; } = new(StringComparer.OrdinalIgnoreCase);

    public MaterialParamPatch GetOrCreatePatch(string key, bool byPath)
    {
        var dict = byPath ? ParamPatchesByPath : ParamPatchesByName;
        if (!dict.TryGetValue(key, out var patch))
        {
            patch = new MaterialParamPatch(
                new Dictionary<string, Vector4>(StringComparer.OrdinalIgnoreCase),
                new Dictionary<string, UTexture2D>(StringComparer.OrdinalIgnoreCase),
                new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase)
            );
            dict[key] = patch;
        }
        return patch;
    }

    public UMaterialInterface? TrySwapMaterial(UMaterialInterface? mat)
    {
        if (mat is null) return null;
        var normPath = Program.NormalizeAssetObjectPath(mat.GetPathName());
        if (MaterialSwapsByPath.TryGetValue(normPath, out var byPath)) return byPath;
        if (MaterialSwapsByName.TryGetValue(mat.Name, out var byName)) return byName;
        return null;
    }

    public MaterialParamPatch? TryGetParamPatch(UMaterialInterface? mat)
    {
        if (mat is null) return null;
        var normPath = Program.NormalizeAssetObjectPath(mat.GetPathName());
        if (ParamPatchesByPath.TryGetValue(normPath, out var byPath)) return byPath;
        if (ParamPatchesByName.TryGetValue(mat.Name, out var byName)) return byName;
        return null;
    }
}

internal sealed record ResolvedMeshPart(
    string Name,
    string PartType,
    int SortOrder,
    USkeletalMesh? SkeletalMesh,
    UStaticMesh? StaticMesh,
    Dictionary<int, UMaterialInterface> MaterialOverrides,
    string? AttachSocketName = null
);

internal sealed record SocketBindingInfo(
    string BoneName,
    Vector3 RelativeTranslationGltf,
    Quaternion RelativeRotationGltf,
    Vector3 RelativeScaleGltf
);

public static class Program
{
    private const float UnitScale = 0.01f;

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public static async Task<int> Main(string[] args)
    {
        try
        {
            string? input = (await Console.In.ReadToEndAsync())?.TrimStart('\uFEFF');
            if (string.IsNullOrWhiteSpace(input))
            {
                WriteJson(new { ok = false, error = "empty request payload on stdin" });
                return 2;
            }

            var req = JsonSerializer.Deserialize<BridgeRequest>(input, JsonOpts);
            if (req is null)
            {
                WriteJson(new { ok = false, error = "failed to deserialize bridge request JSON" });
                return 2;
            }

            return req.Command switch
            {
                "validate-key" => HandleValidateKey(req),
                "verify-usmap" => HandleVerifyUsmap(req),
                "enumerate-cosmetics" => HandleEnumerateCosmetics(req),
                "inspect-variants" => HandleInspectVariants(req),
                "export-gltf" => await HandleExportGltfAsync(req),
                "export-audio" => HandleExportAudio(req),
                "inspect-asset" => HandleInspectAsset(req),
                _ => Fail($"unknown bridge command: {req.Command}")
            };
        }
        catch (Exception ex)
        {
            WriteJson(new { ok = false, error = $"{ex.GetType().Name}: {ex.Message}" });
            return 1;
        }
    }

    private static int Fail(string message)
    {
        WriteJson(new { ok = false, error = message });
        return 1;
    }

    private static void WriteJson(object payload)
    {
        Console.Out.WriteLine(JsonSerializer.Serialize(payload, JsonOpts));
    }

    private static string GetAppDataRoot()
    {
        var localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (string.IsNullOrWhiteSpace(localApp))
        {
            localApp = Path.GetTempPath();
        }
        var root = Path.Combine(localApp, "FortniteCosmeticsExplorer");
        Directory.CreateDirectory(root);
        return root;
    }

    private static void EnsureOodleInitialized(bool allowDownload)
    {
        try
        {
            var oodlePath = Path.Combine(GetAppDataRoot(), "oo2core_9_win64.dll");
            var baseOodle = Path.Combine(AppContext.BaseDirectory, "oo2core_9_win64.dll");
            if (File.Exists(baseOodle))
            {
                OodleHelper.Initialize(baseOodle);
                return;
            }
            if (!File.Exists(oodlePath) && allowDownload)
            {
                OodleHelper.DownloadOodleDll(ref oodlePath);
            }
            if (File.Exists(oodlePath))
            {
                OodleHelper.Initialize(oodlePath);
            }
            else
            {
                OodleHelper.Initialize();
            }
        }
        catch
        {
            // Non-fatal for uncompressed or Zstd-only archives
        }
    }

    private static EGame ParseEGame(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return EGame.GAME_UE6_LATEST;
        }

        if (raw.Equals("GAME_UE5_8", StringComparison.OrdinalIgnoreCase)
            || raw.Equals("GAME_UE5_9", StringComparison.OrdinalIgnoreCase)
            || raw.Equals("GAME_UE5_LATEST", StringComparison.OrdinalIgnoreCase)
            || raw.Equals("GAME_UE6_0", StringComparison.OrdinalIgnoreCase)
            || raw.Equals("GAME_UE6_LATEST", StringComparison.OrdinalIgnoreCase))
        {
            return EGame.GAME_UE6_LATEST;
        }

        if (Enum.TryParse<EGame>(raw, ignoreCase: true, out var parsed))
        {
            return parsed;
        }
        return EGame.GAME_UE6_LATEST;
    }

    private static DefaultFileProvider OpenProvider(BridgeRequest req, bool loadMappings, bool enableOnDemand)
    {
        if (!Directory.Exists(req.PaksDir))
        {
            throw new DirectoryNotFoundException($"Paks directory not found: {req.PaksDir}");
        }

        EnsureOodleInitialized(allowDownload: true);

        var eGame = ParseEGame(req.GameVersion);
        var vc = new VersionContainer(eGame);
        vc.Options["SkeletalMesh.KeepMobileMinLODSettingOnDesktop"] = true;
        vc.Options["StaticMesh.KeepMobileMinLODSettingOnDesktop"] = true;

        var provider = new DefaultFileProvider(
            req.PaksDir,
            SearchOption.TopDirectoryOnly,
            vc,
            StringComparer.OrdinalIgnoreCase
        );

        if (enableOnDemand)
        {
            var chunkCacheDir = Path.Combine(GetAppDataRoot(), "cache", "ondemand_chunks");
            Directory.CreateDirectory(chunkCacheDir);
            provider.OnDemandOptions = new IoStoreOnDemandOptions
            {
                ChunkHostUri = new Uri("https://download.epicgames.com/"),
                ChunkCacheDirectory = new DirectoryInfo(chunkCacheDir),
                Timeout = TimeSpan.FromSeconds(20)
            };
        }

        if (loadMappings && !string.IsNullOrWhiteSpace(req.UsmapPath))
        {
            if (!File.Exists(req.UsmapPath))
            {
                throw new FileNotFoundException($"Usmap file not found: {req.UsmapPath}");
            }
            provider.MappingsContainer = new FileUsmapTypeMappingsProvider(req.UsmapPath);
        }

        provider.Initialize();

        var keys = new Dictionary<FGuid, FAesKey>();
        if (!string.IsNullOrWhiteSpace(req.MainKey))
        {
            keys[new FGuid()] = new FAesKey(NormalizeHexPrefix(req.MainKey));
        }
        if (req.DynamicKeys is not null)
        {
            foreach (var dk in req.DynamicKeys)
            {
                if (string.IsNullOrWhiteSpace(dk.Key) || string.IsNullOrWhiteSpace(dk.PakGuid))
                    continue;
                try
                {
                    keys[new FGuid(dk.PakGuid)] = new FAesKey(NormalizeHexPrefix(dk.Key));
                }
                catch
                {
                    // Skip malformed GUIDs without failing main key mount
                }
            }
        }

        provider.SubmitKeys(keys);
        return provider;
    }

    private static string NormalizeHexPrefix(string key)
    {
        var trimmed = key.Trim();
        return trimmed.StartsWith("0x", StringComparison.OrdinalIgnoreCase)
            ? trimmed
            : "0x" + trimmed;
    }

    private static int HandleVerifyUsmap(BridgeRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.UsmapPath) || !File.Exists(req.UsmapPath))
        {
            WriteJson(new { ok = false, error = $"usmap file not found: {req.UsmapPath}" });
            return 0;
        }

        EnsureOodleInitialized(allowDownload: true);
        var provider = new FileUsmapTypeMappingsProvider(req.UsmapPath);
        var mappings = provider.MappingsForGame;
        var typeCount = mappings?.Types.Count ?? 0;
        var enumCount = mappings?.Enums.Count ?? 0;

        if (typeCount == 0)
        {
            WriteJson(new
            {
                ok = false,
                typeCount,
                enumCount,
                error = "parsed .usmap contains zero Unreal types"
            });
            return 0;
        }

        WriteJson(new
        {
            ok = true,
            typeCount,
            enumCount
        });
        return 0;
    }

    private static int HandleValidateKey(BridgeRequest req)
    {
        using var provider = OpenProvider(req, loadMappings: false, enableOnDemand: false);
        var mounted = provider.MountedVfs;
        var probeName = string.IsNullOrWhiteSpace(req.ProbeFile)
            ? null
            : Path.GetFileName(req.ProbeFile);

        bool probeMatched = false;
        bool probeStillUnloadedMain = false;
        int probeEntryCount = 0;
        int mountedEncryptedMain = 0;
        int unloadedEncryptedMain = 0;
        var zeroGuid = new FGuid();

        foreach (var vfs in provider.UnloadedVfs)
        {
            var vfsName = Path.GetFileName(vfs.Name);
            if (vfs.IsEncrypted && vfs.EncryptionKeyGuid == zeroGuid)
            {
                unloadedEncryptedMain++;
                if (probeName is not null && vfsName.Equals(probeName, StringComparison.OrdinalIgnoreCase))
                {
                    probeStillUnloadedMain = true;
                }
            }
        }

        foreach (var vfs in mounted)
        {
            var vfsName = Path.GetFileName(vfs.Name);
            bool isMainEncrypted = vfs.IsEncrypted && vfs.EncryptionKeyGuid == zeroGuid;
            if (isMainEncrypted)
            {
                mountedEncryptedMain++;
            }
            if (probeName is null || vfsName.Equals(probeName, StringComparison.OrdinalIgnoreCase))
            {
                probeMatched = true;
                probeEntryCount = vfs.FileCount;
                foreach (var kv in vfs.Files)
                {
                    if (kv.Value.TryRead(out var bytes) && bytes.Length > 0)
                    {
                        break;
                    }
                }
            }
        }

        bool validated = !probeStillUnloadedMain
            && mounted.Count > 0
            && unloadedEncryptedMain == 0
            && (probeMatched || mountedEncryptedMain > 0);

        if (!validated)
        {
            WriteJson(new
            {
                ok = false,
                mountedCount = mounted.Count,
                probeMounted = false,
                probeFile = probeName,
                error = $"probe archive '{probeName ?? "any"}' failed header/AES decryption (mountedEncryptedMain={mountedEncryptedMain}, unloadedEncryptedMain={unloadedEncryptedMain})"
            });
            return 0;
        }

        WriteJson(new
        {
            ok = true,
            mountedCount = mounted.Count,
            probeMounted = true,
            probeFile = probeName,
            probeEntryCount = Math.Max(probeEntryCount, mountedEncryptedMain)
        });
        return 0;
    }

    private static int HandleEnumerateCosmetics(BridgeRequest req)
    {
        using var provider = OpenProvider(req, loadMappings: true, enableOnDemand: true);

        var items = new List<CosmeticAssetDto>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var kv in provider.Files)
        {
            var path = kv.Key;
            if (!path.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase))
                continue;

            var normalized = path.Replace('\\', '/');
            if (!TryClassifyCosmeticPath(normalized, out var typeValue, out var className))
                continue;

            var id = Path.GetFileNameWithoutExtension(normalized);
            if (string.IsNullOrWhiteSpace(id) || IsExcludedHelperAsset(id, normalized, typeValue))
                continue;

            if (!seen.Add(id))
                continue;

            var objectPath = normalized[..^7];
            bool modelable = IsModelableType(typeValue);

            items.Add(new CosmeticAssetDto(
                Id: id,
                AssetPath: objectPath,
                ClassName: className,
                DisplayName: null,
                Description: null,
                TypeValue: typeValue,
                RarityValue: "common",
                SeriesBackend: null,
                SetBackend: null,
                MeshAssetPath: modelable ? objectPath : null,
                HasMeshAsset: modelable
            ));
        }

        items.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Id, b.Id));

        WriteJson(new
        {
            ok = true,
            total = items.Count,
            items
        });
        return 0;
    }

    private static int HandleInspectVariants(BridgeRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.AssetPath))
        {
            return Fail("inspect-variants requires assetPath");
        }

        using var provider = OpenProvider(req, loadMappings: true, enableOnDemand: true);
        provider.LoadVirtualPaths();

        var rootObj = LoadRequestedObject(provider, req.AssetPath);
        if (rootObj is null)
        {
            WriteJson(new { ok = false, error = $"asset not found: {req.AssetPath}" });
            return 0;
        }

        var channels = ExtractVariantChannelsDto(rootObj);
        WriteJson(new { ok = true, variants = channels });
        return 0;
    }

    private static List<VariantChannelDto> ExtractVariantChannelsDto(UObject cosmeticObj)
    {
        var channels = new List<VariantChannelDto>();
        foreach (var varObj in LoadObjectArray(cosmeticObj, "ItemVariants"))
        {
            var channelTag = ReadGameplayTag(varObj, "VariantChannelTag");
            var channelShort = ShortTagSuffix(channelTag);
            var channelName = ReadTextProperty(varObj, "VariantChannelName") ?? channelShort ?? varObj.Name;

            var options = new List<VariantOptionDto>();
            foreach (var optProp in new[] { "PartOptions", "MaterialOptions", "MeshOptions", "DynamicOptions", "GenericTagOptions", "ParticleOptions" })
            {
                if (!varObj.TryGetValue(out FStructFallback[] optArr, optProp) || optArr is null || optArr.Length == 0)
                    continue;

                foreach (var opt in optArr)
                {
                    var optTag = ReadGameplayTagFromStruct(opt, "CustomizationVariantTag");
                    var shortTag = ShortTagSuffix(optTag);
                    if (string.IsNullOrWhiteSpace(shortTag)) continue;

                    var optName = ReadTextPropertyFromStruct(opt, "VariantName") ?? shortTag;
                    bool isDefault = false;
                    opt.TryGetValue(out isDefault, "bIsDefault");
                    options.Add(new VariantOptionDto(shortTag, optName, isDefault));
                }
                if (options.Count > 0) break;
            }

            if (options.Count > 1)
            {
                channels.Add(new VariantChannelDto(
                    Channel: channelShort ?? channelName,
                    Type: channelName,
                    Options: options
                ));
            }
        }
        return channels;
    }

    private static bool TryClassifyCosmeticPath(string normalizedPath, out string typeValue, out string className)
    {
        typeValue = "";
        className = "";

        var lower = normalizedPath.ToLowerInvariant();

        if (lower.Contains("/cosmeticshoes/content/assets/items/cosmetics/"))
        {
            var fileName = Path.GetFileNameWithoutExtension(lower);
            if (fileName.StartsWith("shoes_") || fileName.StartsWith("shoe_"))
            {
                typeValue = "shoe";
                className = "CosmeticShoesItemDefinition";
                return true;
            }
            return false;
        }

        int idx = lower.IndexOf("/athena/items/cosmetics/", StringComparison.Ordinal);
        if (idx < 0)
            return false;

        if (lower.Contains("/npclibrary/") || lower.Contains("/tandem/") || lower.Contains("/juno/"))
            return false;

        var sub = lower[(idx + "/athena/items/cosmetics/".Length)..];

        if (sub.StartsWith("characters/"))
        {
            typeValue = "outfit";
            className = "AthenaCharacterItemDefinition";
            return true;
        }
        if (sub.StartsWith("dances/emoji/") || sub.StartsWith("emojis/"))
        {
            typeValue = "emoji";
            className = "AthenaEmojiItemDefinition";
            return true;
        }
        if (sub.StartsWith("dances/sprays/") || sub.StartsWith("sprays/"))
        {
            typeValue = "spray";
            className = "AthenaSprayItemDefinition";
            return true;
        }
        if (sub.StartsWith("dances/toys/") || sub.StartsWith("toys/"))
        {
            typeValue = "toy";
            className = "AthenaToyItemDefinition";
            return true;
        }
        if (sub.StartsWith("dances/"))
        {
            typeValue = "emote";
            className = "AthenaDanceItemDefinition";
            return true;
        }
        if (sub.StartsWith("backpacks/") || sub.StartsWith("petcarriers/"))
        {
            typeValue = "backpack";
            className = "AthenaBackpackItemDefinition";
            return true;
        }
        if (sub.StartsWith("pickaxes/"))
        {
            typeValue = "pickaxe";
            className = "AthenaPickaxeItemDefinition";
            return true;
        }
        if (sub.StartsWith("gliders/"))
        {
            typeValue = "glider";
            className = "AthenaGliderItemDefinition";
            return true;
        }
        if (sub.StartsWith("contrails/"))
        {
            typeValue = "contrail";
            className = "AthenaSkyDiveContrailItemDefinition";
            return true;
        }
        if (sub.StartsWith("itemwraps/"))
        {
            typeValue = "wrap";
            className = "AthenaItemWrapDefinition";
            return true;
        }
        if (sub.StartsWith("musicpacks/"))
        {
            typeValue = "music";
            className = "AthenaMusicPackItemDefinition";
            return true;
        }
        if (sub.StartsWith("loadingscreens/"))
        {
            typeValue = "loadingscreen";
            className = "AthenaLoadingScreenItemDefinition";
            return true;
        }
        if (sub.StartsWith("banners/"))
        {
            typeValue = "banner";
            className = "AthenaBannerTokenType";
            return true;
        }

        return false;
    }

    /// <summary>
    /// Filters out internal helper/sync/follower/intro/NPC/test assets that are not standalone
    /// player cosmetics and previously caused duplicate or "null"-named emotes in the catalog.
    /// </summary>
    private static bool IsExcludedHelperAsset(string id, string normalizedPath, string typeValue)
    {
        var lowerId = id.ToLowerInvariant();
        if (lowerId.Contains("_random") || lowerId.EndsWith("random")
            || lowerId.Contains("_forswitchlod")
            || lowerId.Contains("cid_npc_")
            || lowerId.Contains("_npc")
            || lowerId.Contains("tandem")
            || lowerId.StartsWith("defaultglider")
            || lowerId.StartsWith("defaultpickaxe")
            || lowerId.StartsWith("dev_test_")
            || lowerId.EndsWith("_creative")
            || lowerId.StartsWith("dav2_")
            || lowerId.StartsWith("da_")
            || lowerId.EndsWith("_matda")
            || lowerId.Contains("placeholder")
            || lowerId.StartsWith("mi_")
            || lowerId.StartsWith("t_"))
        {
            return true;
        }

        if (typeValue == "emote")
        {
            // Only real Emote item definitions (EID_*), excluding raw animation sequences or internal sync/follower/intro/NPC stems
            if (!lowerId.StartsWith("eid_"))
                return true;

            if (lowerId.EndsWith("_intro")
                || lowerId.EndsWith("_onlyintro")
                || lowerId.EndsWith("_sync")
                || lowerId.EndsWith("_synch")
                || lowerId.EndsWith("_sycn")
                || (lowerId.EndsWith("sync") && !lowerId.Equals("eid_sync"))
                || lowerId.EndsWith("_syncowned")
                || lowerId.EndsWith("_sync_owned")
                || lowerId.Contains("_sync_")
                || lowerId.Contains("_sycn_")
                || lowerId.EndsWith("_follower")
                || lowerId.Contains("_follower")
                || lowerId.EndsWith("follower")
                || lowerId.Contains("_joiner")
                || lowerId.EndsWith("_leader")
                || lowerId.EndsWith("minileader")
                || lowerId.EndsWith("_owner")
                || lowerId.EndsWith("_owned")
                || lowerId.Contains("_owned_")
                || lowerId.EndsWith("_old")
                || lowerId.EndsWith("_fe")
                || lowerId.EndsWith("_copy")
                || lowerId.EndsWith("raisin")
                || lowerId.EndsWith("creative")
                || lowerId.EndsWith("creativefull")
                || lowerId.Contains("creativefloat")
                || lowerId.Contains("_infinitetolerance")
                || lowerId.StartsWith("eid_generic_hifive_")
                || lowerId.Contains("_freezea") || lowerId.Contains("_freezeb") || lowerId.Contains("_freezec") || lowerId.Contains("_freezed")
                || lowerId.Contains("_freezee") || lowerId.Contains("_freezef") || lowerId.Contains("_freezeg") || lowerId.Contains("_freezeh")
                || lowerId.Contains("_posea") || lowerId.Contains("_poseb") || lowerId.Contains("_posec") || lowerId.Contains("_posed")
                || lowerId.Contains("_posee") || lowerId.Contains("_posef") || lowerId.Contains("_poseg") || lowerId.Contains("_poseh")
                || lowerId.EndsWith("_bassguitar") || lowerId.EndsWith("_leadguitar") || lowerId.EndsWith("_rhythmguitar")
                || lowerId.EndsWith("_acousticguitar") || lowerId.EndsWith("_drums") || lowerId.EndsWith("_banjo")
                || lowerId.EndsWith("_fiddle") || lowerId.EndsWith("_rhythm") || lowerId.EndsWith("_speakers")
                || lowerId.EndsWith("_guitarflame") || lowerId.EndsWith("_guitarsparks")
                || lowerId.EndsWith("_blue") && lowerId.StartsWith("eid_hurtle_")
                || lowerId.EndsWith("_green") && lowerId.StartsWith("eid_hurtle_")
                || lowerId.EndsWith("_purple") && lowerId.StartsWith("eid_hurtle_")
                || lowerId.EndsWith("_red") && lowerId.StartsWith("eid_hurtle_"))
            {
                return true;
            }
        }

        var lowerPath = normalizedPath.ToLowerInvariant();
        return lowerPath.Contains("/materials/")
            || lowerPath.Contains("/textures/")
            || lowerPath.Contains("/meshes/")
            || lowerPath.Contains("/variants/")
            || lowerPath.Contains("/fx/")
            || lowerPath.Contains("/audio/");
    }

    private static bool IsModelableType(string typeValue)
    {
        return typeValue is "outfit" or "backpack" or "pickaxe" or "glider" or "shoe" or "toy" or "emote" or "wrap";
    }

    private static Task<int> HandleExportGltfAsync(BridgeRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.AssetPath) || string.IsNullOrWhiteSpace(req.OutputDir))
        {
            return Task.FromResult(Fail("export-gltf requires assetPath and outputDir"));
        }

        Directory.CreateDirectory(req.OutputDir);
        using var provider = OpenProvider(req, loadMappings: true, enableOnDemand: true);
        provider.LoadVirtualPaths();

        var rootObj = LoadRequestedObject(provider, req.AssetPath);
        if (rootObj is null)
        {
            WriteJson(new
            {
                ok = false,
                error = $"asset not found in mounted paks: {req.AssetPath}"
            });
            return Task.FromResult(0);
        }

        var safeName = SanitizeFileName(rootObj.Name);
        if (string.IsNullOrWhiteSpace(safeName))
        {
            safeName = SanitizeFileName(Path.GetFileNameWithoutExtension(req.AssetPath));
        }
        var outGlbPath = Path.Combine(req.OutputDir, $"{safeName}.glb");

        // 1. Direct animation asset or Emote definition -> export animation + embedded 3D Props + VFX metadata
        if (rootObj is UAnimationAsset directAnim)
        {
            var animErr = ExportEmoteAnimationWithPropsAndVfx(directAnim, safeName, outGlbPath);
            if (animErr is not null)
            {
                WriteJson(new { ok = false, error = animErr });
                return Task.FromResult(0);
            }
            WriteJson(new { ok = true, gltfPath = outGlbPath, exportedFiles = new[] { outGlbPath } });
            return Task.FromResult(0);
        }

        if (rootObj.ExportType.Contains("DanceItemDefinition", StringComparison.OrdinalIgnoreCase)
            || rootObj.ExportType.Contains("ToyItemDefinition", StringComparison.OrdinalIgnoreCase))
        {
            var candidates = ResolveEmoteAnimations(rootObj);
            if (candidates.Count > 0)
            {
                string? lastErr = null;
                foreach (var animAsset in candidates)
                {
                    var animErr = ExportEmoteAnimationWithPropsAndVfx(animAsset, safeName, outGlbPath);
                    if (animErr is null)
                    {
                        WriteJson(new { ok = true, gltfPath = outGlbPath, exportedFiles = new[] { outGlbPath } });
                        return Task.FromResult(0);
                    }
                    lastErr = animErr;
                }
                WriteJson(new { ok = false, error = lastErr ?? $"emote '{rootObj.Name}' failed converting all candidate montages" });
                return Task.FromResult(0);
            }
            if (rootObj.ExportType.Contains("DanceItemDefinition", StringComparison.OrdinalIgnoreCase))
            {
                WriteJson(new
                {
                    ok = false,
                    error = $"emote '{rootObj.Name}' has no loadable animation montage/sequence in mounted paks"
                });
                return Task.FromResult(0);
            }
        }

        // 1a. Pickaxe Swing Action -> export genuine Fortnite Pickaxe swing animation montage/sequence from mounted paks
        bool wantsPickaxeSwing = req.VariantTags is not null
            && req.VariantTags.Any(t => string.Equals(t.Trim(), "action:pickaxe_swing", StringComparison.OrdinalIgnoreCase));
        if (wantsPickaxeSwing && rootObj.ExportType.Contains("Pickaxe", StringComparison.OrdinalIgnoreCase))
        {
            var swingCandidates = ResolvePickaxeSwingAnimations(provider, rootObj);
            if (swingCandidates.Count > 0)
            {
                string? lastSwingErr = null;
                foreach (var swingAnim in swingCandidates)
                {
                    var swingErr = ExportEmoteAnimationWithPropsAndVfx(swingAnim, $"{safeName}_Swing", outGlbPath);
                    if (swingErr is null)
                    {
                        WriteJson(new { ok = true, gltfPath = outGlbPath, exportedFiles = new[] { outGlbPath } });
                        return Task.FromResult(0);
                    }
                    lastSwingErr = swingErr;
                }
                WriteJson(new { ok = false, error = lastSwingErr ?? $"pickaxe '{rootObj.Name}' failed converting swing animations" });
                return Task.FromResult(0);
            }
            WriteJson(new { ok = false, error = $"no Fortnite pickaxe swing animation found in mounted paks for '{rootObj.Name}'" });
            return Task.FromResult(0);
        }

        // 1b. Item Wrap Definition -> apply real Fortnite ItemWrapMaterial onto genuine Fortnite Weapon/Vehicle 3D mesh
        if (rootObj.ExportType.Contains("ItemWrapDefinition", StringComparison.OrdinalIgnoreCase))
        {
            var wrapErr = ExportItemWrapToGlb(provider, rootObj, safeName, req.VariantTags, outGlbPath);
            if (wrapErr is not null)
            {
                WriteJson(new { ok = false, error = wrapErr });
                return Task.FromResult(0);
            }
            WriteJson(new { ok = true, gltfPath = outGlbPath, exportedFiles = new[] { outGlbPath } });
            return Task.FromResult(0);
        }

        // 2. Mesh or Cosmetic Item Definition -> collect base parts, apply requested ItemVariants, & export unified GLB
        var variantState = new VariantApplicationState();
        var parts = CollectCosmeticMeshParts(rootObj, req.VariantTags, variantState);
        if (parts.Count == 0)
        {
            WriteJson(new
            {
                ok = false,
                error = $"no exportable skeletal or static mesh found for '{rootObj.Name}' ({rootObj.ExportType})"
            });
            return Task.FromResult(0);
        }

        var meshErr = ExportMergedMeshPartsToGlb(safeName, parts, variantState, outGlbPath);
        if (meshErr is not null)
        {
            WriteJson(new { ok = false, error = meshErr });
            return Task.FromResult(0);
        }

        WriteJson(new
        {
            ok = true,
            gltfPath = outGlbPath,
            exportedFiles = new[] { outGlbPath }
        });
        return Task.FromResult(0);
    }

    private static UObject? LoadRequestedObject(DefaultFileProvider provider, string rawAssetPath)
    {
        // Strip optional variant cache suffix (#v=...) if callers pass cache key
        var baseAsset = rawAssetPath.Split('#')[0];
        var cleaned = NormalizeAssetObjectPath(baseAsset);

        if (provider.TryLoadPackageObject(cleaned, out var directObj))
            return directObj;

        var fixedPath = provider.FixPath(cleaned);
        if (!string.IsNullOrWhiteSpace(fixedPath) && provider.TryLoadPackageObject(fixedPath, out var fixedObj))
            return fixedObj;

        if (provider.TryLoadPackage(cleaned, out var directPkg))
        {
            var primary = PickPrimaryExport(directPkg, Path.GetFileNameWithoutExtension(cleaned));
            if (primary is not null) return primary;
        }

        var stem = Path.GetFileNameWithoutExtension(cleaned.Replace('\\', '/'));
        if (!string.IsNullOrWhiteSpace(stem))
        {
            var suffix = "/" + stem + ".uasset";
            string? matchedFile = null;
            foreach (var key in provider.Files.Keys)
            {
                var norm = key.Replace('\\', '/');
                if (!norm.EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
                    continue;
                if (norm.Contains("/Athena/Items/Cosmetics/", StringComparison.OrdinalIgnoreCase)
                    || norm.Contains("/CosmeticShoes/Content/Assets/Items/Cosmetics/", StringComparison.OrdinalIgnoreCase))
                {
                    matchedFile = norm;
                    break;
                }
                matchedFile ??= norm;
            }

            if (matchedFile is not null)
            {
                var pkgPath = matchedFile[..^7];
                if (provider.TryLoadPackageObject(pkgPath, out var foundObj))
                    return foundObj;
                if (provider.TryLoadPackage(pkgPath, out var foundPkg))
                {
                    return PickPrimaryExport(foundPkg, stem);
                }
            }
        }

        return null;
    }

    private static UObject? PickPrimaryExport(CUE4Parse.UE4.Assets.IPackage pkg, string? preferredName)
    {
        UObject? fallback = null;
        foreach (var exp in pkg.GetExports())
        {
            fallback ??= exp;
            if (!string.IsNullOrWhiteSpace(preferredName)
                && exp.Name.Equals(preferredName, StringComparison.OrdinalIgnoreCase))
            {
                return exp;
            }
            if (exp is USkeletalMesh or UStaticMesh or UAnimationAsset)
            {
                return exp;
            }
        }
        return fallback;
    }

    private static List<UAnimationAsset> ResolveEmoteAnimations(UObject emoteObj)
    {
        var results = new List<UAnimationAsset>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void AddIfNew(UAnimationAsset? anim)
        {
            if (anim is null) return;
            if (seen.Add(anim.GetPathName()))
                results.Add(anim);
        }

        foreach (var prop in new[]
        {
            "FrontEndAnimation",
            "Animation",
            "FrontEndAnimationFemaleOverride",
            "AnimationFemaleOverride"
        })
        {
            if (TryLoadReferencedObject<UAnimationAsset>(emoteObj, prop, out var anim))
                AddIfNew(anim);
        }

        // Fallback: FrontEndAnimationOverrides / AnimationOverrides (body-type-only / female-only emotes)
        foreach (var arrProp in new[] { "FrontEndAnimationOverrides", "AnimationOverrides" })
        {
            if (emoteObj.TryGetValue(out FStructFallback[] overrides, arrProp) && overrides is not null)
            {
                foreach (var ov in overrides)
                {
                    if (ov.TryGetValue(out FSoftObjectPath montageSoft, "EmoteMontage")
                        && !string.IsNullOrWhiteSpace(montageSoft.AssetPathName.Text))
                    {
                        try
                        {
                            if (montageSoft.TryLoad<UAnimationAsset>(out var anim))
                                AddIfNew(anim);
                        }
                        catch { }
                    }
                }
            }
        }

        return results;
    }

    /// <summary>
    /// Resolves genuine Fortnite pickaxe swing animation montages/sequences directly from the
    /// mounted game paks, matching the pickaxe's melee style (DualWield, Polearm, 1H Sword, or 2H Standard).
    /// </summary>
    private static List<UAnimationAsset> ResolvePickaxeSwingAnimations(DefaultFileProvider provider, UObject pickaxeObj)
    {
        var results = new List<UAnimationAsset>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void AddAnim(UAnimationAsset? anim)
        {
            if (anim is null) return;
            if (seen.Add(anim.GetPathName()))
                results.Add(anim);
        }

        bool isDualWield = false;
        bool isPolearm = false;
        bool isOneHandedSword = false;

        var signalTokens = new List<string> { pickaxeObj.Name };

        void CollectStyleHints(IReadOnlyList<FPropertyTag>? props, int depth = 0)
        {
            if (props is null || depth > 3) return;
            foreach (var p in props)
            {
                var pName = p.Name.Text ?? "";
                var gv = p.Tag?.GenericValue;
                if (gv is null) continue;

                if (pName.Equals("WeaponMeshOffhandOverride", StringComparison.OrdinalIgnoreCase))
                {
                    if (gv is FSoftObjectPath offSoft && !string.IsNullOrWhiteSpace(offSoft.AssetPathName.Text))
                        isDualWield = true;
                    else if (gv is FPackageIndex offIdx && !offIdx.IsNull)
                        isDualWield = true;
                }

                if (gv is FSoftObjectPath soft && !string.IsNullOrWhiteSpace(soft.AssetPathName.Text))
                {
                    signalTokens.Add(soft.AssetPathName.Text);
                }
                else if (gv is FPackageIndex pkgIdx && !pkgIdx.IsNull)
                {
                    signalTokens.Add(pkgIdx.Name);
                }
                else if (gv is FName fn)
                {
                    signalTokens.Add(fn.Text);
                }
                else if (gv is FStructFallback fb)
                {
                    CollectStyleHints(fb.Properties, depth + 1);
                }
                else if (gv is FInstancedStruct inst && inst.NonConstStruct is FStructFallback instFb)
                {
                    CollectStyleHints(instFb.Properties, depth + 1);
                }
                else if (gv is UScriptArray arr)
                {
                    foreach (var elem in arr.Properties)
                    {
                        if (elem.GenericValue is FStructFallback elemFb)
                            CollectStyleHints(elemFb.Properties, depth + 1);
                        else if (elem.GenericValue is FInstancedStruct elemInst && elemInst.NonConstStruct is FStructFallback elemInstFb)
                            CollectStyleHints(elemInstFb.Properties, depth + 1);
                        else if (elem.GenericValue is FName elemFn)
                            signalTokens.Add(elemFn.Text);
                    }
                }
            }
        }

        CollectStyleHints(pickaxeObj.Properties);
        if (TryLoadReferencedObject<UObject>(pickaxeObj, "WeaponDefinition", out var wepDef) && wepDef is not null)
        {
            signalTokens.Add(wepDef.Name);
            CollectStyleHints(wepDef.Properties);
            foreach (var animProp in new[] { "FrontEndSwingMontage", "SwingMontage", "AttackMontage" })
            {
                if (TryLoadReferencedObject<UAnimationAsset>(wepDef, animProp, out var directSwing))
                    AddAnim(directSwing);
            }
        }

        var joinedHints = string.Join(" ", signalTokens);
        if (joinedHints.Contains("DualWield", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("_Dual", StringComparison.OrdinalIgnoreCase))
        {
            isDualWield = true;
        }
        else if (joinedHints.Contains("Polearm", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Spear", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Staff", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Lance", StringComparison.OrdinalIgnoreCase))
        {
            isPolearm = true;
        }
        else if (joinedHints.Contains("BRsword", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("OneHanded", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("1H_", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Sword", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Katana", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Blade", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Saber", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Claymore", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Rapier", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Scimitar", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Cutlass", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Machete", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Dagger", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Broadsword", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Longsword", StringComparison.OrdinalIgnoreCase)
            || joinedHints.Contains("Bat", StringComparison.OrdinalIgnoreCase))
        {
            isOneHandedSword = true;
        }

        var candidatePaths = new List<string>();
        if (isDualWield)
        {
            candidatePaths.Add("FortniteGame/Content/Animation/Game/MainPlayer/Montages/FrontendPickAxe/Dual/FrontEnd_DualWield_Swing_M");
            candidatePaths.Add("FortniteGame/Content/Animation/Game/MainPlayer/Combat/Melee/DualWield/DualWield_Swing1_CMM");
        }
        else if (isPolearm)
        {
            candidatePaths.Add("FortniteGame/Plugins/GameFeatures/BRCosmetics/Content/Animation/Game/MainPlayer/Combat/Melee/TwoHanded/Polearm/Polearm_Swing1_CMM");
            candidatePaths.Add("FortniteGame/Content/Animation/Game/MainPlayer/Montages/FrontendPickAxe/2hands/FrontEnd_PickAxe_Swing_M");
        }
        else if (isOneHandedSword)
        {
            candidatePaths.Add("FortniteGame/Plugins/GameFeatures/BRCosmetics/Content/Animation/Game/MainPlayer/Combat/Melee/OneHanded/BR_sword/BRSword_swing2");
            candidatePaths.Add("FortniteGame/Content/Animation/Game/MainPlayer/Montages/FrontendPickAxe/Sword/FrontEnd_Sword_Swing_M");
            candidatePaths.Add("FortniteGame/Content/Animation/Game/MainPlayer/Montages/FrontendPickAxe/2hands/FrontEnd_PickAxe_Swing_M");
        }

        // Standard 2-handed Fortnite locker pickaxe swing animations (universal fallback)
        candidatePaths.Add("FortniteGame/Content/Animation/Game/MainPlayer/Montages/FrontendPickAxe/2hands/FrontEnd_PickAxe_Swing_M");
        candidatePaths.Add("FortniteGame/Content/Animation/Game/MainPlayer/Combat/Melee/PickAxe_Swing1");
        candidatePaths.Add("FortniteGame/Content/Animation/Game/MainPlayer/Combat/Melee/PickAxe_swing2");

        foreach (var path in candidatePaths)
        {
            if (provider.TryLoadPackageObject<UAnimationAsset>(path, out var animObj) && animObj is not null)
            {
                AddAnim(animObj);
            }
            else if (provider.TryLoadPackage(path, out var pkg))
            {
                var exp = pkg.GetExports().OfType<UAnimationAsset>().FirstOrDefault();
                if (exp is not null) AddAnim(exp);
            }
        }

        // Dynamic pak fallback in case a future Fortnite update relocates these animation folders
        if (results.Count == 0)
        {
            var needles = isDualWield
                ? new[] { "FrontEnd_DualWield_Swing", "DualWield_Swing1", "FrontEnd_PickAxe_Swing" }
                : isPolearm
                    ? new[] { "Polearm_Swing1", "FrontEnd_PickAxe_Swing", "PickAxe_Swing1" }
                    : isOneHandedSword
                        ? new[] { "BRSword_swing", "FrontEnd_PickAxe_Swing", "PickAxe_Swing1" }
                        : new[] { "FrontEnd_PickAxe_Swing", "PickAxe_Swing1", "PickAxe_swing2" };

            foreach (var needle in needles)
            {
                foreach (var key in provider.Files.Keys)
                {
                    if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                    if (!key.Contains(needle, StringComparison.OrdinalIgnoreCase)) continue;
                    var pkgPath = key.Replace('\\', '/')[..^7];
                    if (provider.TryLoadPackageObject<UAnimationAsset>(pkgPath, out var dynAnim) && dynAnim is not null)
                    {
                        AddAnim(dynAnim);
                        break;
                    }
                }
                if (results.Count >= 2) break;
            }
        }

        return results;
    }

    private static List<ResolvedMeshPart> CollectCosmeticMeshParts(
        UObject obj,
        List<string>? requestedVariantTags,
        VariantApplicationState variantState)
    {
        var parts = new List<ResolvedMeshPart>();
        var seenMeshPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        if (obj is USkeletalMesh directSkel)
        {
            parts.Add(new ResolvedMeshPart(directSkel.Name, "body", 0, directSkel, null, new()));
            return parts;
        }
        if (obj is UStaticMesh directStat)
        {
            parts.Add(new ResolvedMeshPart(directStat.Name, "prop", 0, null, directStat, new()));
            return parts;
        }

        if (obj.ExportType.Contains("CustomCharacterPart", StringComparison.OrdinalIgnoreCase))
        {
            AddPartFromCharacterPart(obj, parts, seenMeshPaths);
            return parts;
        }

        // 1. Outfits: BaseCharacterParts
        foreach (var partObj in LoadObjectArray(obj, "BaseCharacterParts"))
        {
            AddPartFromCharacterPart(partObj, parts, seenMeshPaths);
        }

        // 2. Backpacks / Shoes / Outfits: CharacterParts
        foreach (var partObj in LoadObjectArray(obj, "CharacterParts"))
        {
            AddPartFromCharacterPart(partObj, parts, seenMeshPaths);
        }

        // 2b. Pet Carriers (AthenaPetCarrierItemDefinition): also load DefaultPet -> PetPrefabClass
        // so the actual 3D pet animal (Bonesy, Grogu, Dragon, Claptrap, etc.) is exported attached to
        // the carrier's pet socket (never merged at origin or colliding with carrier skeleton bones!).
        if (TryLoadReferencedObject<UObject>(obj, "DefaultPet", out var defaultPet) && defaultPet is not null)
        {
            string? petAttachSocket = null;
            foreach (var sockOwner in new[] { obj, defaultPet })
            {
                foreach (var sockProp in new[] { "PetAttachmentSocketName", "AttachSocketName", "SocketName" })
                {
                    if (sockOwner.TryGetValue(out FName sn, sockProp) && !string.IsNullOrWhiteSpace(sn.Text))
                    {
                        petAttachSocket = sn.Text;
                        break;
                    }
                }
                if (!string.IsNullOrWhiteSpace(petAttachSocket)) break;
            }

            var petRawParts = new List<ResolvedMeshPart>();
            var petOverrides = ExtractMaterialOverrides(defaultPet);
            TryAddDirectMeshesFromObject(defaultPet, petOverrides, petRawParts, seenMeshPaths);
            foreach (var bpProp in new[] { "PetPrefabClass", "ActorClass" })
            {
                if (TryLoadReferencedObject<UObject>(defaultPet, bpProp, out var petBpClass) && petBpClass is not null)
                {
                    ExtractMeshesFromBlueprint(petBpClass, petRawParts, seenMeshPaths);
                }
            }

            for (int pi = 0; pi < petRawParts.Count; pi++)
            {
                var p = petRawParts[pi];
                // SortOrder 100+ guarantees the Carrier mesh & skeleton are ALWAYS exported first!
                parts.Add(p with
                {
                    PartType = "pet",
                    SortOrder = 100 + pi,
                    AttachSocketName = petAttachSocket,
                });
            }
        }

        // 3. Legacy Chapter 1/2 Outfits: HeroDefinition -> Specializations -> CharacterParts
        if (parts.Count == 0 && TryLoadReferencedObject<UObject>(obj, "HeroDefinition", out var heroObj) && heroObj is not null)
        {
            foreach (var specObj in LoadObjectArray(heroObj, "Specializations"))
            {
                foreach (var cpObj in LoadObjectArray(specObj, "CharacterParts"))
                {
                    AddPartFromCharacterPart(cpObj, parts, seenMeshPaths);
                }
                if (parts.Count > 0) break;
            }
        }

        // 4. Pickaxes: WeaponDefinition -> WeaponMeshOverride / WeaponMeshOffhandOverride / SkeletalMesh / StaticMesh
        if (TryLoadReferencedObject<UObject>(obj, "WeaponDefinition", out var weaponDef) && weaponDef is not null)
        {
            var weaponOverrides = ExtractMaterialOverrides(weaponDef);
            var itemOverrides = ExtractMaterialOverrides(obj);
            foreach (var kv in itemOverrides) weaponOverrides[kv.Key] = kv.Value;

            TryAddDirectMeshesFromObject(weaponDef, weaponOverrides, parts, seenMeshPaths);
        }

        // 5. Gliders, Shoes, Toys, Direct mesh properties on the cosmetic definition itself
        var selfOverrides = ExtractMaterialOverrides(obj);
        TryAddDirectMeshesFromObject(obj, selfOverrides, parts, seenMeshPaths);

        // 6. Toys & Blueprint-based Gliders / Props: inspect ToyActorClass / ParachutePrefabClass CDO components
        if (parts.Count == 0)
        {
            foreach (var bpProp in new[] { "ToyActorClass", "ParachutePrefabClass", "ActorClass" })
            {
                if (TryLoadReferencedObject<UObject>(obj, bpProp, out var bpClass) && bpClass is not null)
                {
                    ExtractMeshesFromBlueprint(bpClass, parts, seenMeshPaths);
                    if (parts.Count > 0) break;
                }
            }
        }

        // 7. DataList structs (UE5.4+ FortCosmeticItemDefinition data fragments)
        if (parts.Count == 0 && obj.TryGetValue(out FInstancedStruct[] dataList, "DataList") && dataList is not null)
        {
            foreach (var inst in dataList)
            {
                if (inst.NonConstStruct is FStructFallback fallback)
                {
                    foreach (var cpObj in LoadObjectArrayFromStruct(fallback, "CharacterParts"))
                    {
                        AddPartFromCharacterPart(cpObj, parts, seenMeshPaths);
                    }
                    TryAddDirectMeshesFromStruct(fallback, selfOverrides, parts, seenMeshPaths);
                }
            }
        }

        // 8. Apply requested ItemVariants (Part swaps, Mesh swaps, Material swaps, Material parameter overrides)
        if (requestedVariantTags is { Count: > 0 })
        {
            ApplyItemVariants(obj, requestedVariantTags, parts, variantState);
        }

        parts.Sort((a, b) => a.SortOrder.CompareTo(b.SortOrder));
        return parts;
    }

    private static void ApplyItemVariants(
        UObject cosmeticObj,
        List<string> requestedTags,
        List<ResolvedMeshPart> parts,
        VariantApplicationState variantState)
    {
        var reqSet = new HashSet<string>(
            requestedTags
                .Where(t => !string.IsNullOrWhiteSpace(t))
                .Select(t => t.Trim()),
            StringComparer.OrdinalIgnoreCase
        );
        if (reqSet.Count == 0) return;

        foreach (var varObj in LoadObjectArray(cosmeticObj, "ItemVariants"))
        {
            var channelTag = ReadGameplayTag(varObj, "VariantChannelTag");
            var channelShort = ShortTagSuffix(channelTag) ?? "";

            foreach (var optProp in new[]
            {
                "PartOptions",
                "MaterialOptions",
                "MeshOptions",
                "DynamicOptions",
                "GenericTagOptions",
                "ParticleOptions"
            })
            {
                if (!varObj.TryGetValue(out FStructFallback[] optArr, optProp) || optArr is null || optArr.Length == 0)
                    continue;

                foreach (var opt in optArr)
                {
                    if (!VariantOptionMatches(opt, channelShort, reqSet))
                        continue;

                    // 1) VariantParts -> swap/remove/add CharacterParts by CharacterPartType!
                    var variantPartObjs = LoadObjectArrayFromStruct(opt, "VariantParts");
                    if (variantPartObjs.Count > 0)
                    {
                        var replacementByType = new Dictionary<string, List<ResolvedMeshPart>>(StringComparer.OrdinalIgnoreCase);
                        var removedTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                        foreach (var vp in variantPartObjs)
                        {
                            var partType = GetPartTypeKey(vp);
                            var tempParts = new List<ResolvedMeshPart>();
                            var tempSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                            AddPartFromCharacterPart(vp, tempParts, tempSeen);

                            if (tempParts.Count == 0)
                            {
                                // Variant specifies an empty part (e.g. Hat_Empty for "No Helmet" / "Mask Off")
                                removedTypes.Add(partType);
                            }
                            else
                            {
                                if (!replacementByType.TryGetValue(partType, out var bucket))
                                {
                                    bucket = new List<ResolvedMeshPart>();
                                    replacementByType[partType] = bucket;
                                }
                                bucket.AddRange(tempParts);
                            }
                        }

                        // Remove base parts whose CharacterPartType is being replaced or cleared
                        parts.RemoveAll(p =>
                            removedTypes.Contains(p.PartType)
                            || replacementByType.ContainsKey(p.PartType));

                        foreach (var bucket in replacementByType.Values)
                        {
                            parts.AddRange(bucket);
                        }
                    }

                    // 2) VariantMeshes -> swap meshes on Pickaxes / Gliders / Backpacks
                    if (opt.TryGetValue(out FStructFallback[] meshSwaps, "VariantMeshes") && meshSwaps is not null)
                    {
                        foreach (var ms in meshSwaps)
                        {
                            if (!ms.TryGetValue(out FSoftObjectPath toSwap, "MeshToSwap")
                                || !ms.TryGetValue(out FSoftObjectPath overrideMesh, "OverrideMesh")
                                || string.IsNullOrWhiteSpace(overrideMesh.AssetPathName.Text))
                                continue;

                            try
                            {
                                if (overrideMesh.TryLoad(out var loadedOverride) && loadedOverride is not null)
                                {
                                    var swapNorm = NormalizeAssetObjectPath(toSwap.AssetPathName.Text);
                                    var swapStem = Path.GetFileNameWithoutExtension(swapNorm);
                                    variantState.MeshSwapsByPath[swapNorm] = loadedOverride;
                                    if (!string.IsNullOrWhiteSpace(swapStem))
                                        variantState.MeshSwapsByName[swapStem] = loadedOverride;
                                }
                            }
                            catch { }
                        }
                    }

                    // 3) VariantMaterials -> MaterialToSwap -> OverrideMaterial
                    if (opt.TryGetValue(out FStructFallback[] matSwaps, "VariantMaterials") && matSwaps is not null)
                    {
                        foreach (var ms in matSwaps)
                        {
                            if (!ms.TryGetValue(out FSoftObjectPath overrideMatSoft, "OverrideMaterial")
                                || string.IsNullOrWhiteSpace(overrideMatSoft.AssetPathName.Text))
                                continue;

                            try
                            {
                                if (!overrideMatSoft.TryLoad<UMaterialInterface>(out var overrideMat) || overrideMat is null)
                                    continue;

                                if (ms.TryGetValue(out FSoftObjectPath toSwapSoft, "MaterialToSwap")
                                    && !string.IsNullOrWhiteSpace(toSwapSoft.AssetPathName.Text))
                                {
                                    var swapNorm = NormalizeAssetObjectPath(toSwapSoft.AssetPathName.Text);
                                    var swapStem = Path.GetFileNameWithoutExtension(swapNorm);
                                    variantState.MaterialSwapsByPath[swapNorm] = overrideMat;
                                    if (!string.IsNullOrWhiteSpace(swapStem))
                                        variantState.MaterialSwapsByName[swapStem] = overrideMat;
                                }
                                else if (ms.TryGetValue(out int slotIdx, "MaterialOverrideIndex"))
                                {
                                    // Direct slot override on all active parts
                                    foreach (var p in parts)
                                        p.MaterialOverrides[slotIdx] = overrideMat;
                                }
                            }
                            catch { }
                        }
                    }

                    // 4) VariantMaterialParams -> ColorParams / TextureParams / FloatParams
                    if (opt.TryGetValue(out FStructFallback[] paramBlocks, "VariantMaterialParams") && paramBlocks is not null)
                    {
                        foreach (var block in paramBlocks)
                        {
                            if (!block.TryGetValue(out FSoftObjectPath[] targets, "MaterialsToAlter") || targets is null)
                                continue;

                            var colors = new List<(string Name, Vector4 Value)>();
                            if (block.TryGetValue(out FStructFallback[] colorParams, "ColorParams") && colorParams is not null)
                            {
                                foreach (var cp in colorParams)
                                {
                                    if (cp.TryGetValue(out FName pname, "ParamName")
                                        && cp.TryGetValue(out FLinearColor lcol, "Value"))
                                    {
                                        colors.Add((pname.Text, new Vector4(
                                            Math.Clamp(lcol.R, 0f, 4f),
                                            Math.Clamp(lcol.G, 0f, 4f),
                                            Math.Clamp(lcol.B, 0f, 4f),
                                            Math.Clamp(lcol.A, 0f, 1f)
                                        )));
                                    }
                                }
                            }

                            var textures = new List<(string Name, UTexture2D Value)>();
                            if (block.TryGetValue(out FStructFallback[] texParams, "TextureParams") && texParams is not null)
                            {
                                foreach (var tp in texParams)
                                {
                                    if (tp.TryGetValue(out FName pname, "ParamName")
                                        && tp.TryGetValue(out FSoftObjectPath tSoft, "Value")
                                        && !string.IsNullOrWhiteSpace(tSoft.AssetPathName.Text))
                                    {
                                        try
                                        {
                                            if (tSoft.TryLoad<UTexture2D>(out var tex) && tex is not null)
                                                textures.Add((pname.Text, tex));
                                        }
                                        catch { }
                                    }
                                }
                            }

                            var floats = new List<(string Name, float Value)>();
                            if (block.TryGetValue(out FStructFallback[] floatParams, "FloatParams") && floatParams is not null)
                            {
                                foreach (var fp in floatParams)
                                {
                                    if (fp.TryGetValue(out FName pname, "ParamName")
                                        && fp.TryGetValue(out float fval, "Value"))
                                    {
                                        floats.Add((pname.Text, fval));
                                    }
                                }
                            }

                            if (colors.Count == 0 && textures.Count == 0 && floats.Count == 0)
                                continue;

                            foreach (var targetSoft in targets)
                            {
                                if (string.IsNullOrWhiteSpace(targetSoft.AssetPathName.Text)) continue;
                                var tNorm = NormalizeAssetObjectPath(targetSoft.AssetPathName.Text);
                                var tStem = Path.GetFileNameWithoutExtension(tNorm);

                                void MergeInto(MaterialParamPatch patch)
                                {
                                    foreach (var (k, v) in colors) patch.ColorParams[k] = v;
                                    foreach (var (k, v) in textures) patch.TextureParams[k] = v;
                                    foreach (var (k, v) in floats) patch.FloatParams[k] = v;
                                }

                                MergeInto(variantState.GetOrCreatePatch(tNorm, byPath: true));
                                if (!string.IsNullOrWhiteSpace(tStem))
                                    MergeInto(variantState.GetOrCreatePatch(tStem, byPath: false));
                            }
                        }
                    }
                }
            }
        }

        // Apply any accumulated VariantMeshes swaps to resolved parts
        if (variantState.MeshSwapsByPath.Count > 0 || variantState.MeshSwapsByName.Count > 0)
        {
            for (int i = 0; i < parts.Count; i++)
            {
                var p = parts[i];
                UObject? currentMesh = (UObject?)p.SkeletalMesh ?? p.StaticMesh;
                if (currentMesh is null) continue;
                var norm = NormalizeAssetObjectPath(currentMesh.GetPathName());
                if (!variantState.MeshSwapsByPath.TryGetValue(norm, out var swapped)
                    && !variantState.MeshSwapsByName.TryGetValue(currentMesh.Name, out swapped))
                {
                    continue;
                }
                if (swapped is USkeletalMesh newSkel)
                {
                    parts[i] = p with { Name = newSkel.Name, SkeletalMesh = newSkel, StaticMesh = null };
                }
                else if (swapped is UStaticMesh newStat)
                {
                    parts[i] = p with { Name = newStat.Name, SkeletalMesh = null, StaticMesh = newStat };
                }
            }
        }
    }

    private static bool VariantOptionMatches(FStructFallback opt, string channelShort, HashSet<string> reqSet)
    {
        var fullTag = ReadGameplayTagFromStruct(opt, "CustomizationVariantTag") ?? "";
        var shortTag = ShortTagSuffix(fullTag) ?? "";
        var optName = ReadTextPropertyFromStruct(opt, "VariantName") ?? "";

        if (!string.IsNullOrEmpty(fullTag) && reqSet.Contains(fullTag)) return true;
        if (!string.IsNullOrEmpty(shortTag) && reqSet.Contains(shortTag)) return true;
        if (!string.IsNullOrEmpty(channelShort) && !string.IsNullOrEmpty(shortTag)
            && reqSet.Contains($"{channelShort}:{shortTag}")) return true;
        if (!string.IsNullOrEmpty(optName) && reqSet.Contains(optName)) return true;
        return false;
    }

    private static void AddPartFromCharacterPart(
        UObject partObj,
        List<ResolvedMeshPart> parts,
        HashSet<string> seenMeshPaths)
    {
        var overrides = ExtractMaterialOverrides(partObj);
        string partType = GetPartTypeKey(partObj);
        int sortOrder = ClassifyPartSortOrder(partObj);
        bool addedAny = false;

        // 1. Standard SkeletalMesh / StaticMesh (ignoring Hat_Empty / Empty placeholder meshes!)
        if (TryLoadReferencedObject<USkeletalMesh>(partObj, "SkeletalMesh", out var skel)
            && skel is not null
            && !IsPlaceholderEmptyMesh(skel.Name))
        {
            var key = skel.GetPathName();
            if (seenMeshPaths.Add(key))
            {
                parts.Add(new ResolvedMeshPart(skel.Name, partType, sortOrder, skel, null, overrides));
                addedAny = true;
            }
        }
        else if (TryLoadReferencedObject<UStaticMesh>(partObj, "StaticMesh", out var stat)
            && stat is not null
            && !IsPlaceholderEmptyMesh(stat.Name))
        {
            var key = stat.GetPathName();
            if (seenMeshPaths.Add(key))
            {
                parts.Add(new ResolvedMeshPart(stat.Name, partType, sortOrder, null, stat, overrides));
                addedAny = true;
            }
        }

        // 2. Shoes / Kicks & Mutable Parts: inspect CosmeticPartDataList (SkeletalMeshParameters + MaterialParameters)
        if (!addedAny && partObj.TryGetValue(out FInstancedStruct[] partDataList, "CosmeticPartDataList") && partDataList is not null)
        {
            foreach (var inst in partDataList)
            {
                if (inst.NonConstStruct is not FStructFallback fb) continue;

                var shoeMatOverrides = new Dictionary<int, UMaterialInterface>(overrides);
                if (fb.TryGetValue(out FStructFallback[] matParams, "MaterialParameters") && matParams is not null)
                {
                    int slot = 0;
                    foreach (var mp in matParams)
                    {
                        if (mp.TryGetValue(out FSoftObjectPath matSoft, "ParameterValue")
                            && !string.IsNullOrWhiteSpace(matSoft.AssetPathName.Text))
                        {
                            try
                            {
                                if (matSoft.TryLoad<UMaterialInterface>(out var loadedMat) && loadedMat is not null)
                                {
                                    shoeMatOverrides[slot++] = loadedMat;
                                }
                            }
                            catch { }
                        }
                    }
                }

                if (fb.TryGetValue(out FStructFallback[] meshParams, "SkeletalMeshParameters") && meshParams is not null)
                {
                    foreach (var mp in meshParams)
                    {
                        if (mp.TryGetValue(out FSoftObjectPath meshSoft, "ParameterValue")
                            && !string.IsNullOrWhiteSpace(meshSoft.AssetPathName.Text))
                        {
                            try
                            {
                                if (meshSoft.TryLoad<USkeletalMesh>(out var shoeSkel)
                                    && shoeSkel is not null
                                    && !IsPlaceholderEmptyMesh(shoeSkel.Name)
                                    && seenMeshPaths.Add(shoeSkel.GetPathName()))
                                {
                                    parts.Add(new ResolvedMeshPart(
                                        shoeSkel.Name,
                                        partType,
                                        sortOrder,
                                        shoeSkel,
                                        null,
                                        new(shoeMatOverrides)
                                    ));
                                }
                            }
                            catch { }
                        }
                    }
                }
            }
        }
    }

    private static bool IsPlaceholderEmptyMesh(string meshName)
    {
        var lower = meshName.ToLowerInvariant();
        return lower == "hat_empty"
            || lower == "empty"
            || lower.EndsWith("_empty")
            || lower.Contains("_empty_")
            || lower.Contains("empty_mesh")
            || lower.Contains("emptyhead")
            || lower.Contains("emptybody");
    }

    private static string GetPartTypeKey(UObject partObj)
    {
        if (partObj.TryGetValue(out FName partType, "CharacterPartType"))
        {
            var raw = partType.Text;
            var idx = raw.LastIndexOf("::", StringComparison.Ordinal);
            var clean = (idx >= 0 ? raw[(idx + 2)..] : raw).Trim().ToLowerInvariant();
            if (!string.IsNullOrEmpty(clean)) return clean;
        }
        var name = partObj.Name.ToLowerInvariant();
        if (name.Contains("body")) return "body";
        if (name.Contains("head")) return "head";
        if (name.Contains("face")) return "face";
        if (name.Contains("hat")) return "hat";
        if (name.Contains("backpack")) return "backpack";
        return "misc";
    }

    private static int ClassifyPartSortOrder(UObject partObj)
    {
        var key = GetPartTypeKey(partObj);
        return key switch
        {
            "body" => 0,
            "head" => 1,
            "face" => 2,
            "hat" => 3,
            "backpack" => 4,
            _ => 5
        };
    }

    private static void TryAddDirectMeshesFromObject(
        UObject obj,
        Dictionary<int, UMaterialInterface> overrides,
        List<ResolvedMeshPart> parts,
        HashSet<string> seenMeshPaths)
    {
        foreach (var prop in new[]
        {
            "WeaponMeshOverride",
            "WeaponMeshOffhandOverride",
            "SkeletalMesh",
            "LeftShoeSkeletalMesh",
            "RightShoeSkeletalMesh",
            "Mesh",
            "StaticMesh",
            "PickupStaticMesh"
        })
        {
            if (TryLoadReferencedObject<USkeletalMesh>(obj, prop, out var skel)
                && skel is not null
                && !IsPlaceholderEmptyMesh(skel.Name))
            {
                if (seenMeshPaths.Add(skel.GetPathName()))
                {
                    parts.Add(new ResolvedMeshPart(skel.Name, "prop", parts.Count, skel, null, new(overrides)));
                }
            }
            else if (TryLoadReferencedObject<UStaticMesh>(obj, prop, out var stat)
                && stat is not null
                && !IsPlaceholderEmptyMesh(stat.Name))
            {
                if (seenMeshPaths.Add(stat.GetPathName()))
                {
                    parts.Add(new ResolvedMeshPart(stat.Name, "prop", parts.Count, null, stat, new(overrides)));
                }
            }
        }
    }

    private static void TryAddDirectMeshesFromStruct(
        FStructFallback st,
        Dictionary<int, UMaterialInterface> overrides,
        List<ResolvedMeshPart> parts,
        HashSet<string> seenMeshPaths)
    {
        foreach (var prop in new[] { "SkeletalMesh", "StaticMesh", "Mesh", "WeaponMeshOverride" })
        {
            if (st.TryGetValue(out FSoftObjectPath soft, prop) && !string.IsNullOrWhiteSpace(soft.AssetPathName.Text))
            {
                try
                {
                    if (soft.TryLoad(out var loaded) && loaded is not null)
                    {
                        if (loaded is USkeletalMesh skel
                            && !IsPlaceholderEmptyMesh(skel.Name)
                            && seenMeshPaths.Add(skel.GetPathName()))
                        {
                            parts.Add(new ResolvedMeshPart(skel.Name, "prop", parts.Count, skel, null, new(overrides)));
                        }
                        else if (loaded is UStaticMesh stat
                            && !IsPlaceholderEmptyMesh(stat.Name)
                            && seenMeshPaths.Add(stat.GetPathName()))
                        {
                            parts.Add(new ResolvedMeshPart(stat.Name, "prop", parts.Count, null, stat, new(overrides)));
                        }
                    }
                }
                catch { }
            }
        }
    }

    /// <summary>
    /// Inspects a BlueprintGeneratedClass package (such as ToyActorClass, ActorProp, or Glider BP)
    /// to extract SkeletalMesh / StaticMesh components declared on its CDO or SCS nodes.
    /// </summary>
    private static void ExtractMeshesFromBlueprint(
        UObject bpClassOrObj,
        List<ResolvedMeshPart> parts,
        HashSet<string> seenMeshPaths)
    {
        var pkg = bpClassOrObj.Owner;
        if (pkg is null) return;

        foreach (var exp in pkg.GetExports())
        {
            var t = exp.ExportType;
            if (!t.Contains("MeshComponent", StringComparison.OrdinalIgnoreCase)
                && !t.Contains("Default__", StringComparison.OrdinalIgnoreCase)
                && !exp.Name.StartsWith("Default__", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            var compOverrides = new Dictionary<int, UMaterialInterface>();
            if (exp.TryGetValue(out FPackageIndex[] ovMats, "OverrideMaterials") && ovMats is not null)
            {
                for (int i = 0; i < ovMats.Length; i++)
                {
                    if (!ovMats[i].IsNull && ovMats[i].TryLoad<UMaterialInterface>(out var m) && m is not null)
                        compOverrides[i] = m;
                }
            }

            foreach (var prop in new[] { "SkeletalMesh", "SkinnedAsset", "StaticMesh", "Mesh" })
            {
                if (TryLoadReferencedObject<USkeletalMesh>(exp, prop, out var skel)
                    && skel is not null
                    && !IsPlaceholderEmptyMesh(skel.Name)
                    && seenMeshPaths.Add(skel.GetPathName()))
                {
                    parts.Add(new ResolvedMeshPart(skel.Name, "prop", parts.Count, skel, null, new(compOverrides)));
                }
                else if (TryLoadReferencedObject<UStaticMesh>(exp, prop, out var stat)
                    && stat is not null
                    && !IsPlaceholderEmptyMesh(stat.Name)
                    && seenMeshPaths.Add(stat.GetPathName()))
                {
                    parts.Add(new ResolvedMeshPart(stat.Name, "prop", parts.Count, null, stat, new(compOverrides)));
                }
            }

            // Blueprint CDOs (e.g. Default__B_PetInst_Bonesy_C) sometimes reference a child component like PetMesh
            foreach (var compProp in new[] { "PetMesh", "MeshComponent", "SkeletalMeshComponent" })
            {
                if (TryLoadReferencedObject<UObject>(exp, compProp, out var subComp) && subComp is not null)
                {
                    var subOverrides = new Dictionary<int, UMaterialInterface>();
                    if (subComp.TryGetValue(out FPackageIndex[] subOvMats, "OverrideMaterials") && subOvMats is not null)
                    {
                        for (int i = 0; i < subOvMats.Length; i++)
                        {
                            if (!subOvMats[i].IsNull && subOvMats[i].TryLoad<UMaterialInterface>(out var m) && m is not null)
                                subOverrides[i] = m;
                        }
                    }
                    foreach (var prop in new[] { "SkeletalMesh", "SkinnedAsset", "StaticMesh", "Mesh" })
                    {
                        if (TryLoadReferencedObject<USkeletalMesh>(subComp, prop, out var skel)
                            && skel is not null
                            && !IsPlaceholderEmptyMesh(skel.Name)
                            && seenMeshPaths.Add(skel.GetPathName()))
                        {
                            parts.Add(new ResolvedMeshPart(skel.Name, "prop", parts.Count, skel, null, new(subOverrides)));
                        }
                        else if (TryLoadReferencedObject<UStaticMesh>(subComp, prop, out var stat)
                            && stat is not null
                            && !IsPlaceholderEmptyMesh(stat.Name)
                            && seenMeshPaths.Add(stat.GetPathName()))
                        {
                            parts.Add(new ResolvedMeshPart(stat.Name, "prop", parts.Count, null, stat, new(subOverrides)));
                        }
                    }
                }
            }
        }
    }

    private static Dictionary<int, UMaterialInterface> ExtractMaterialOverrides(UObject obj)
    {
        var map = new Dictionary<int, UMaterialInterface>();
        if (obj.TryGetValue(out FStructFallback[] overrides, "MaterialOverrides") && overrides is not null)
        {
            foreach (var ov in overrides)
            {
                int slotIdx = 0;
                if (ov.TryGetValue(out int idx, "MaterialOverrideIndex"))
                {
                    slotIdx = idx;
                }
                UMaterialInterface? mat = null;
                if (ov.TryGetValue(out FSoftObjectPath softMat, "OverrideMaterial")
                    && !string.IsNullOrWhiteSpace(softMat.AssetPathName.Text))
                {
                    try
                    {
                        if (softMat.TryLoad<UMaterialInterface>(out var loadedMat))
                            mat = loadedMat;
                    }
                    catch { }
                }
                else if (ov.TryGetValue(out FPackageIndex pkgMat, "OverrideMaterial") && !pkgMat.IsNull)
                {
                    try
                    {
                        if (pkgMat.TryLoad<UMaterialInterface>(out var loadedMat))
                            mat = loadedMat;
                    }
                    catch { }
                }
                if (mat is not null)
                {
                    map[slotIdx] = mat;
                }
            }
        }
        return map;
    }

    private static bool TryLoadReferencedObject<T>(UObject owner, string propName, out T? result) where T : UObject
    {
        result = null;
        if (owner.TryGetValue(out FSoftObjectPath soft, propName) && !string.IsNullOrWhiteSpace(soft.AssetPathName.Text))
        {
            try
            {
                if (soft.TryLoad<T>(out var loaded) && loaded is not null)
                {
                    result = loaded;
                    return true;
                }
            }
            catch { }
        }
        if (owner.TryGetValue(out FPackageIndex pkgIdx, propName) && !pkgIdx.IsNull)
        {
            try
            {
                if (pkgIdx.TryLoad<T>(out var loaded) && loaded is not null)
                {
                    result = loaded;
                    return true;
                }
            }
            catch { }
        }
        return false;
    }

    private static List<UObject> LoadObjectArray(UObject owner, string propName)
    {
        var list = new List<UObject>();
        if (owner.TryGetValue(out FSoftObjectPath[] softArr, propName) && softArr is not null)
        {
            foreach (var soft in softArr)
            {
                if (string.IsNullOrWhiteSpace(soft.AssetPathName.Text)) continue;
                try
                {
                    if (soft.TryLoad(out var loaded) && loaded is not null)
                        list.Add(loaded);
                }
                catch { }
            }
        }
        if (list.Count == 0 && owner.TryGetValue(out FPackageIndex[] pkgArr, propName) && pkgArr is not null)
        {
            foreach (var pkg in pkgArr)
            {
                if (pkg.IsNull) continue;
                try
                {
                    if (pkg.TryLoad(out var loaded) && loaded is not null)
                        list.Add(loaded);
                }
                catch { }
            }
        }
        return list;
    }

    private static List<UObject> LoadObjectArrayFromStruct(FStructFallback owner, string propName)
    {
        var list = new List<UObject>();
        if (owner.TryGetValue(out FSoftObjectPath[] softArr, propName) && softArr is not null)
        {
            foreach (var soft in softArr)
            {
                if (string.IsNullOrWhiteSpace(soft.AssetPathName.Text)) continue;
                try
                {
                    if (soft.TryLoad(out var loaded) && loaded is not null)
                        list.Add(loaded);
                }
                catch { }
            }
        }
        if (list.Count == 0 && owner.TryGetValue(out FPackageIndex[] pkgArr, propName) && pkgArr is not null)
        {
            foreach (var pkg in pkgArr)
            {
                if (pkg.IsNull) continue;
                try
                {
                    if (pkg.TryLoad(out var loaded) && loaded is not null)
                        list.Add(loaded);
                }
                catch { }
            }
        }
        return list;
    }

    private static string? ReadGameplayTag(UObject owner, string propName)
    {
        if (owner.TryGetValue(out FStructFallback fb, propName))
            return ReadGameplayTagFromFallback(fb);
        if (owner.TryGetValue(out FName fn, propName))
            return fn.Text;
        return null;
    }

    private static string? ReadGameplayTagFromStruct(FStructFallback owner, string propName)
    {
        if (owner.TryGetValue(out FStructFallback fb, propName))
            return ReadGameplayTagFromFallback(fb);
        if (owner.TryGetValue(out FName fn, propName))
            return fn.Text;
        return null;
    }

    private static string? ReadGameplayTagFromFallback(FStructFallback fb)
    {
        if (fb.TryGetValue(out FName tagName, "TagName"))
            return tagName.Text;
        foreach (var p in fb.Properties)
        {
            if (p.Tag?.GenericValue is FName fn) return fn.Text;
            if (p.Tag?.GenericValue is string s && !string.IsNullOrWhiteSpace(s)) return s;
        }
        return null;
    }

    private static string? ShortTagSuffix(string? fullTag)
    {
        if (string.IsNullOrWhiteSpace(fullTag)) return null;
        var dot = fullTag.LastIndexOf('.');
        return dot >= 0 ? fullTag[(dot + 1)..].Trim() : fullTag.Trim();
    }

    private static string? ReadTextProperty(UObject obj, string propName)
    {
        if (obj.TryGetValue(out FText text, propName))
        {
            var s = text.Text?.Trim();
            if (!string.IsNullOrEmpty(s)) return s;
        }
        if (obj.TryGetValue(out string str, propName))
        {
            var s = str.Trim();
            if (!string.IsNullOrEmpty(s)) return s;
        }
        return null;
    }

    private static string? ReadTextPropertyFromStruct(FStructFallback obj, string propName)
    {
        if (obj.TryGetValue(out FText text, propName))
        {
            var s = text.Text?.Trim();
            if (!string.IsNullOrEmpty(s)) return s;
        }
        if (obj.TryGetValue(out string str, propName))
        {
            var s = str.Trim();
            if (!string.IsNullOrEmpty(s)) return s;
        }
        return null;
    }

    /// <summary>
    /// Builds ONE self-contained binary `.glb` merging all skeletal/static parts of a cosmetic
    /// onto a unified skeleton hierarchy with per-part MaterialOverrides, VariantMaterials,
    /// VariantMaterialParams, and embedded PBR textures.
    /// </summary>
    private static string? ExportMergedMeshPartsToGlb(
        string cosmeticName,
        List<ResolvedMeshPart> parts,
        VariantApplicationState variantState,
        string outputGlbPath)
    {
        var options = new ExportOptions(
            meshFormat: EMeshFormat.Gltf2,
            meshQuality: EMeshQuality.Highest,
            textureFormat: ETextureFormat.Png,
            exportMaterials: true,
            exportMorphTargets: false
        );

        var session = new ExportSession(options);
        var materialFormat = new GltfMaterialFormat(options, session);
        var materialCache = new Dictionary<string, MaterialBuilder>(StringComparer.OrdinalIgnoreCase);

        var sceneBuilder = new SceneBuilder(cosmeticName);
        var armatureRoot = new NodeBuilder($"{cosmeticName}_Armature");
        var sharedBones = new Dictionary<string, NodeBuilder>(StringComparer.OrdinalIgnoreCase);
        var carrierSockets = new Dictionary<string, SocketBindingInfo>(StringComparer.OrdinalIgnoreCase);
        bool carrierHasBounds = false;
        var carrierMin = new Vector3(float.PositiveInfinity);
        var carrierMax = new Vector3(float.NegativeInfinity);

        int exportedPartCount = 0;
        var partErrors = new List<string>();

        foreach (var part in parts)
        {
            try
            {
                bool isPetPart = string.Equals(part.PartType, "pet", StringComparison.OrdinalIgnoreCase);

                if (isPetPart)
                {
                    var (attachParent, extraLoc, extraRot, extraScale) = ResolvePetCarrierAttachNode(
                        part.AttachSocketName,
                        sharedBones,
                        carrierSockets,
                        armatureRoot,
                        carrierHasBounds,
                        carrierMin,
                        carrierMax
                    );

                    var petAttachNode = attachParent
                        .CreateNode($"pet_attach_{exportedPartCount}")
                        .WithLocalTranslation(extraLoc)
                        .WithLocalRotation(extraRot)
                        .WithLocalScale(extraScale);

                    var petWorldMatrix = petAttachNode.WorldMatrix;

                    if (part.SkeletalMesh is not null)
                    {
                        using var dto = new SkeletalMeshDto(part.SkeletalMesh, options);
                        if (dto.LODs.Count == 0)
                        {
                            partErrors.Add($"{part.Name}: skeletal mesh has 0 LODs");
                            continue;
                        }

                        var lod = dto.LODs[0];
                        var petLocalBones = new Dictionary<string, NodeBuilder>(StringComparer.OrdinalIgnoreCase);
                        var partJoints = MergeSkeletonBones(
                            dto.Bones,
                            petAttachNode,
                            petLocalBones,
                            bonePrefix: $"pet_{exportedPartCount}_"
                        );

                        var meshBuilder = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexJoints4>(part.Name);
                        PopulateMeshSections(
                            meshBuilder,
                            lod,
                            part.MaterialOverrides,
                            variantState,
                            options,
                            session,
                            materialFormat,
                            materialCache,
                            isSkinned: true
                        );

                        // Passing petWorldMatrix ensures IBM = Inverse(jointWorld) * petWorldMatrix,
                        // keeping vertices in pet-local space while placing the pet at the carrier socket!
                        sceneBuilder.AddSkinnedMesh(meshBuilder, petWorldMatrix, partJoints);
                        exportedPartCount++;
                    }
                    else if (part.StaticMesh is not null)
                    {
                        using var dto = new StaticMeshDto(part.StaticMesh, options);
                        if (dto.LODs.Count == 0)
                        {
                            partErrors.Add($"{part.Name}: static mesh has 0 LODs");
                            continue;
                        }

                        var lod = dto.LODs[0];
                        var meshBuilder = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>(part.Name);
                        PopulateMeshSections(
                            meshBuilder,
                            lod,
                            part.MaterialOverrides,
                            variantState,
                            options,
                            session,
                            materialFormat,
                            materialCache,
                            isSkinned: false
                        );

                        sceneBuilder.AddRigidMesh(meshBuilder, petWorldMatrix);
                        exportedPartCount++;
                    }
                    continue;
                }

                if (part.SkeletalMesh is not null)
                {
                    CollectSocketsFromSkeletalMesh(part.SkeletalMesh, carrierSockets);

                    using var dto = new SkeletalMeshDto(part.SkeletalMesh, options);
                    if (dto.LODs.Count == 0)
                    {
                        partErrors.Add($"{part.Name}: skeletal mesh has 0 LODs");
                        continue;
                    }

                    var lod = dto.LODs[0];
                    AccumulateLodBounds(lod, ref carrierHasBounds, ref carrierMin, ref carrierMax);
                    var partJoints = MergeSkeletonBones(dto.Bones, armatureRoot, sharedBones, bonePrefix: null);

                    var meshBuilder = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexJoints4>(part.Name);
                    PopulateMeshSections(
                        meshBuilder,
                        lod,
                        part.MaterialOverrides,
                        variantState,
                        options,
                        session,
                        materialFormat,
                        materialCache,
                        isSkinned: true
                    );

                    sceneBuilder.AddSkinnedMesh(meshBuilder, Matrix4x4.Identity, partJoints);
                    exportedPartCount++;
                }
                else if (part.StaticMesh is not null)
                {
                    using var dto = new StaticMeshDto(part.StaticMesh, options);
                    if (dto.LODs.Count == 0)
                    {
                        partErrors.Add($"{part.Name}: static mesh has 0 LODs");
                        continue;
                    }

                    var lod = dto.LODs[0];
                    AccumulateLodBounds(lod, ref carrierHasBounds, ref carrierMin, ref carrierMax);
                    var meshBuilder = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>(part.Name);
                    PopulateMeshSections(
                        meshBuilder,
                        lod,
                        part.MaterialOverrides,
                        variantState,
                        options,
                        session,
                        materialFormat,
                        materialCache,
                        isSkinned: false
                    );

                    sceneBuilder.AddRigidMesh(meshBuilder, Matrix4x4.Identity);
                    exportedPartCount++;
                }
            }
            catch (Exception ex)
            {
                partErrors.Add($"{part.Name}: {ex.Message}");
            }
        }

        if (exportedPartCount == 0)
        {
            return partErrors.Count > 0
                ? string.Join("; ", partErrors)
                : $"no mesh parts could be converted for '{cosmeticName}'";
        }

        var model = sceneBuilder.ToGltf2();
        model.SaveGLB(outputGlbPath);
        return null;
    }

    private static void CollectSocketsFromSkeletalMesh(
        USkeletalMesh mesh,
        Dictionary<string, SocketBindingInfo> targetMap)
    {
        void ReadSocketArray(FPackageIndex[]? sockets)
        {
            if (sockets is null) return;
            foreach (var sockRef in sockets)
            {
                if (sockRef.IsNull) continue;
                try
                {
                    if (!sockRef.TryLoad(out var sObj) || sObj is null) continue;
                    if (!sObj.TryGetValue(out FName sockName, "SocketName") || string.IsNullOrWhiteSpace(sockName.Text))
                        continue;
                    if (!sObj.TryGetValue(out FName boneName, "BoneName") || string.IsNullOrWhiteSpace(boneName.Text))
                        continue;

                    Vector3 relLoc = Vector3.Zero;
                    if (sObj.TryGetValue(out FVector lv, "RelativeLocation"))
                        relLoc = (Vector3)Gltf.SwapYZ(lv * UnitScale);

                    Quaternion relRot = Quaternion.Identity;
                    if (sObj.TryGetValue(out FRotator rv, "RelativeRotation"))
                        relRot = ToGltfQuaternion(RotatorToQuat(rv));

                    Vector3 relScale = Vector3.One;
                    if (sObj.TryGetValue(out FVector sv, "RelativeScale"))
                        relScale = SanitizeScale((Vector3)Gltf.SwapYZ(sv));

                    targetMap[sockName.Text] = new SocketBindingInfo(boneName.Text, relLoc, relRot, relScale);
                }
                catch { }
            }
        }

        if (mesh.TryGetValue(out FPackageIndex[] meshSockets, "Sockets"))
        {
            ReadSocketArray(meshSockets);
        }

        if (mesh.Skeleton.TryLoad<USkeleton>(out var skel) && skel is not null)
        {
            ReadSocketArray(skel.Sockets);
        }
    }

    private static void AccumulateLodBounds<TVertex>(
        MeshLodDto<TVertex> lod,
        ref bool hasBounds,
        ref Vector3 minV,
        ref Vector3 maxV) where TVertex : struct, IMeshVertex
    {
        var verts = lod.Vertices;
        if (verts is null || verts.Length == 0) return;
        for (int i = 0; i < verts.Length; i++)
        {
            var p = (Vector3)Gltf.SwapYZ(verts[i].Position * UnitScale);
            if (!float.IsFinite(p.X) || !float.IsFinite(p.Y) || !float.IsFinite(p.Z)) continue;
            minV = Vector3.Min(minV, p);
            maxV = Vector3.Max(maxV, p);
            hasBounds = true;
        }
    }

    private static (NodeBuilder Parent, Vector3 ExtraLoc, Quaternion ExtraRot, Vector3 ExtraScale)
        ResolvePetCarrierAttachNode(
            string? explicitSocketName,
            Dictionary<string, NodeBuilder> carrierBones,
            Dictionary<string, SocketBindingInfo> carrierSockets,
            NodeBuilder fallbackRoot,
            bool carrierHasBounds,
            Vector3 carrierMin,
            Vector3 carrierMax)
    {
        // 1. Explicit socket/bone name declared on AthenaPetCarrierItemDefinition / DefaultPet
        if (!string.IsNullOrWhiteSpace(explicitSocketName))
        {
            if (carrierSockets.TryGetValue(explicitSocketName, out var expSock)
                && carrierBones.TryGetValue(expSock.BoneName, out var expBone))
            {
                return (expBone, expSock.RelativeTranslationGltf, expSock.RelativeRotationGltf, expSock.RelativeScaleGltf);
            }
            if (carrierBones.TryGetValue(explicitSocketName, out var expDirect))
            {
                return (expDirect, Vector3.Zero, Quaternion.Identity, Vector3.One);
            }
        }

        // 2. Any socket on the carrier mesh/skeleton explicitly meant for the pet
        foreach (var kv in carrierSockets)
        {
            if (kv.Key.Contains("pet", StringComparison.OrdinalIgnoreCase)
                && carrierBones.TryGetValue(kv.Value.BoneName, out var sockBone))
            {
                return (sockBone, kv.Value.RelativeTranslationGltf, kv.Value.RelativeRotationGltf, kv.Value.RelativeScaleGltf);
            }
        }

        // 3. Secondary semantic carrier sockets (attach / seat / hover / nest / basket / saddle)
        string[] socketKeywords = ["attach", "seat", "hover", "nest", "basket", "saddle", "carrier", "pod"];
        foreach (var kw in socketKeywords)
        {
            foreach (var kv in carrierSockets)
            {
                if (kv.Key.Contains(kw, StringComparison.OrdinalIgnoreCase)
                    && carrierBones.TryGetValue(kv.Value.BoneName, out var sockBone))
                {
                    return (sockBone, kv.Value.RelativeTranslationGltf, kv.Value.RelativeRotationGltf, kv.Value.RelativeScaleGltf);
                }
            }
        }

        // 4. Semantic carrier bones (e.g. `hover` on Grogu's pram, `pet_attach`, `basket`, `seat`, `pack`)
        string[] boneKeywords = ["pet_attach", "pet_socket", "pet_root", "pet", "hover", "seat", "basket", "nest", "saddle", "carrier", "pod", "pack"];
        foreach (var kw in boneKeywords)
        {
            foreach (var kv in carrierBones)
            {
                if (kv.Key.Equals(kw, StringComparison.OrdinalIgnoreCase))
                    return (kv.Value, Vector3.Zero, Quaternion.Identity, Vector3.One);
            }
            foreach (var kv in carrierBones)
            {
                if (kv.Key.Contains(kw, StringComparison.OrdinalIgnoreCase))
                    return (kv.Value, Vector3.Zero, Quaternion.Identity, Vector3.One);
            }
        }

        // 5. Geometric center fallback so the pet sits inside/atop the carrier instead of floating at origin
        if (carrierHasBounds)
        {
            var center = (carrierMin + carrierMax) * 0.5f;
            float seatY = carrierMin.Y + (carrierMax.Y - carrierMin.Y) * 0.42f;
            return (fallbackRoot, new Vector3(center.X, seatY, center.Z), Quaternion.Identity, Vector3.One);
        }

        return (fallbackRoot, Vector3.Zero, Quaternion.Identity, Vector3.One);
    }

    private static NodeBuilder[] MergeSkeletonBones(
        IReadOnlyList<MeshBoneDto> bones,
        NodeBuilder armatureRoot,
        Dictionary<string, NodeBuilder> sharedBones,
        string? bonePrefix)
    {
        var result = new NodeBuilder[bones.Count];
        var children = new List<int>[bones.Count];
        for (int i = 0; i < bones.Count; i++) children[i] = [];
        for (int i = 0; i < bones.Count; i++)
        {
            var p = bones[i].ParentIndex;
            if (p >= 0 && p < bones.Count) children[p].Add(i);
        }

        for (int i = 0; i < bones.Count; i++)
        {
            if (bones[i].ParentIndex != -1) continue;

            var stack = new Stack<(int index, NodeBuilder parent)>();
            stack.Push((i, armatureRoot));
            while (stack.Count > 0)
            {
                var (idx, parentNode) = stack.Pop();
                var bone = bones[idx];
                var nodeName = string.IsNullOrEmpty(bonePrefix) ? bone.Name : $"{bonePrefix}{bone.Name}";

                if (!sharedBones.TryGetValue(nodeName, out var node))
                {
                    var sq = Gltf.SwapYZ(bone.Transform.Rotation);
                    var rot = new Quaternion(sq.X, sq.Y, sq.Z, sq.W);
                    if (rot.LengthSquared() < 1e-8f || float.IsNaN(rot.X))
                        rot = Quaternion.Identity;
                    else
                        rot = Quaternion.Normalize(rot);

                    var tr = (Vector3)Gltf.SwapYZ(bone.Transform.Translation * UnitScale);
                    var sc = SanitizeScale((Vector3)Gltf.SwapYZ(bone.Transform.Scale3D));

                    node = parentNode
                        .CreateNode(nodeName)
                        .WithLocalRotation(rot)
                        .WithLocalTranslation(tr)
                        .WithLocalScale(sc);
                    sharedBones[nodeName] = node;
                }

                result[idx] = node;
                foreach (var childIdx in children[idx])
                {
                    stack.Push((childIdx, node));
                }
            }
        }

        for (int i = 0; i < bones.Count; i++)
        {
            if (result[i] is null)
            {
                var bone = bones[i];
                var nodeName = string.IsNullOrEmpty(bonePrefix) ? bone.Name : $"{bonePrefix}{bone.Name}";
                if (!sharedBones.TryGetValue(nodeName, out var node))
                {
                    node = armatureRoot.CreateNode(nodeName);
                    sharedBones[nodeName] = node;
                }
                result[i] = node;
            }
        }

        return result;
    }

    private static Vector3 SanitizeScale(Vector3 s)
    {
        static float Fix(float v)
        {
            if (!float.IsFinite(v) || MathF.Abs(v) < 1e-4f) return 1.0f;
            return v;
        }
        return new Vector3(Fix(s.X), Fix(s.Y), Fix(s.Z));
    }

    private static MaterialBuilder BuildPbrMaterial(
        UMaterialInterface? overrideMat,
        MeshMaterialDto? slot,
        string fallbackName,
        VariantApplicationState? variantState,
        ExportOptions options,
        ExportSession session,
        GltfMaterialFormat materialFormat,
        Dictionary<string, MaterialBuilder> cache)
    {
        UMaterialInterface? mat = overrideMat;
        if (mat is null && slot?.Material is { } reference && !reference.IsNull)
        {
            try
            {
                if (reference.TryLoad<UMaterialInterface>(out var loadedMat))
                    mat = loadedMat;
            }
            catch { }
        }

        // Apply VariantMaterials swap (e.g. Blackheart Blue Clothing material swap)
        var originalMat = mat;
        if (variantState is not null && mat is not null)
        {
            var swapped = variantState.TrySwapMaterial(mat);
            if (swapped is not null) mat = swapped;
        }

        var patch = variantState?.TryGetParamPatch(mat) ?? variantState?.TryGetParamPatch(originalMat);
        var name = mat?.Name ?? slot?.Name ?? fallbackName;
        var cacheKey = $"{mat?.GetPathName() ?? name}|patch={(patch is not null ? patch.GetHashCode().ToString() : "0")}";

        if (cache.TryGetValue(cacheKey, out var cached))
            return cached;

        try
        {
            if (options.ExportMaterials && mat is not null)
            {
                var builder = new MaterialBuilder(name)
                    .WithBaseColor(Vector4.One)
                    .WithMetallicRoughness(0, 1);

                var resolvedPbr = session.ResolveMaterial(mat, options.MaterialDepth);
                materialFormat.Apply(resolvedPbr, builder);

                // Prevent UE5 Char2026 textureless translucent Eyeshell / Cornea domes, Eyelashes,
                // Transparent overlays, and FlyawayHair cards from exporting as solid opaque pure white,
                // and recover missing BaseColor/Emissive textures & colors from MaterialInstanceConstant parameters!
                var lowerMatName = name.ToLowerInvariant();
                bool hasBaseImage = builder.GetChannel(KnownChannel.BaseColor)?.Texture is not null;
                if (!hasBaseImage && mat is UMaterialInstanceConstant)
                {
                    hasBaseImage = TryPopulateMissingMaterialInstanceParams(mat, builder, options);
                }

                if (!hasBaseImage)
                {
                    if (lowerMatName == "transparent"
                        || lowerMatName.Contains("_transparent")
                        || lowerMatName.Contains("transparent_")
                        || lowerMatName.Contains("eyeshell") || lowerMatName.Contains("eye_shell")
                        || lowerMatName.Contains("cornea") || lowerMatName.Contains("eyemoisture")
                        || lowerMatName.Contains("eye_moisture") || lowerMatName.Contains("eyeocclusion")
                        || lowerMatName.Contains("tearline") || lowerMatName.Contains("shadowproxy"))
                    {
                        builder.WithBaseColor(new Vector4(1f, 1f, 1f, 0.04f))
                            .WithMetallicRoughness(0.05f, 0.05f)
                            .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
                    }
                    else if (lowerMatName.Contains("flyawayhair") || lowerMatName.Contains("flyaway_hair"))
                    {
                        builder.WithBaseColor(new Vector4(0.85f, 0.85f, 0.9f, 0.06f))
                            .WithMetallicRoughness(0.0f, 0.65f)
                            .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
                    }
                    else if (lowerMatName.Contains("eyelash") || lowerMatName.Contains("lashes"))
                    {
                        builder.WithBaseColor(new Vector4(0.11f, 0.08f, 0.07f, 0.78f))
                            .WithMetallicRoughness(0.0f, 0.85f)
                            .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
                    }
                }

                // Apply VariantMaterialParams overrides (colors / textures / emissives)
                if (patch is not null)
                {
                    ApplyMaterialParamPatch(builder, patch, options);
                }

                cache[cacheKey] = builder;
                return builder;
            }
        }
        catch
        {
            // Fall back to default PBR material when an individual shader fails conversion
        }

        var fallback = new MaterialBuilder(name).WithBaseColor(Vector4.One).WithMetallicRoughness(0, 1);
        cache[cacheKey] = fallback;
        return fallback;
    }

    /// <summary>
    /// Walks a UMaterialInstanceConstant and its Parent chain to recover Diffuse/BaseColor/Emissive
    /// textures and Vector/Scalar PBR parameters that CUE4Parse's default resolver did not map
    /// (e.g. emote weapon/gadget shaders like MI_Gadget_HotRanchRip).
    /// </summary>
    private static bool TryPopulateMissingMaterialInstanceParams(
        UMaterialInterface startMat,
        MaterialBuilder builder,
        ExportOptions options)
    {
        bool foundBaseTexture = false;
        bool foundBaseColor = false;
        bool foundEmissive = builder.GetChannel(KnownChannel.Emissive)?.Texture is not null;
        float? metallicVal = null;
        float? roughnessVal = null;

        UMaterialInterface? current = startMat;
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        for (int depth = 0; depth < 5 && current is not null; depth++)
        {
            if (!visited.Add(current.GetPathName())) break;

            if (current is UMaterialInstanceConstant mic)
            {
                // 1. Scan TextureParameterValues for Diffuse / BaseColor / Albedo / Emissive
                if (mic.TextureParameterValues is not null)
                {
                    UTexture? bestBaseTex = null;
                    int bestBaseScore = -1;

                    foreach (var tp in mic.TextureParameterValues)
                    {
                        var pName = (tp.ParameterInfo?.Name.Text ?? tp.Name ?? "").ToLowerInvariant();
                        if (string.IsNullOrWhiteSpace(pName)) continue;

                        UTexture? tex = null;
                        try
                        {
                            if (tp.ParameterValue is not null && tp.ParameterValue.TryLoad<UTexture>(out var loadedTex))
                                tex = loadedTex;
                        }
                        catch { }
                        if (tex is null) continue;

                        if (!foundEmissive && (pName.Contains("emissive") || pName.Contains("glow")))
                        {
                            try
                            {
                                var png = MaterialTextureConverter.Encode(new FMaterialTexture(tex), options);
                                if (png is { Length: > 0 })
                                {
                                    ImageBuilder img = png;
                                    img.Name = tex.Name;
                                    builder.WithChannelImage(KnownChannel.Emissive, img);
                                    foundEmissive = true;
                                }
                            }
                            catch { }
                            continue;
                        }

                        if (!foundBaseTexture)
                        {
                            bool excluded = pName.Contains("normal") || pName.Contains("_n")
                                || pName.Contains("spec") || pName.Contains("_s")
                                || pName.Contains("rough") || pName.Contains("metal")
                                || pName.Contains("mask") || pName.Contains("noise")
                                || pName.Contains("alpha") || pName.Contains("opacity")
                                || pName.Contains("orm") || pName.Contains("srm")
                                || pName.Contains("ao") || pName.Contains("ambient")
                                || pName.Contains("bump") || pName.Contains("height")
                                || pName.Contains("detail") || pName.Contains("fx")
                                || pName.Contains("emissive") || pName.Contains("glow");
                            if (excluded) continue;

                            int score = 0;
                            if (pName.Contains("diffuse") || pName.Contains("basecolor") || pName.Contains("albedo"))
                                score = 100;
                            else if (pName.Contains("color") || pName.Contains("main") || pName.EndsWith("_d"))
                                score = 70;
                            else if (pName.Contains("tex") || pName.Contains("layer"))
                                score = 40;

                            if (score > bestBaseScore)
                            {
                                bestBaseScore = score;
                                bestBaseTex = tex;
                            }
                        }
                    }

                    if (!foundBaseTexture && bestBaseTex is not null)
                    {
                        try
                        {
                            var png = MaterialTextureConverter.Encode(new FMaterialTexture(bestBaseTex), options);
                            if (png is { Length: > 0 })
                            {
                                ImageBuilder img = png;
                                img.Name = bestBaseTex.Name;
                                builder.WithChannelImage(KnownChannel.BaseColor, img);
                                foundBaseTexture = true;
                            }
                        }
                        catch { }
                    }
                }

                // 2. Scan VectorParameterValues for BaseColor / Tint / EmissiveColor
                if (mic.VectorParameterValues is not null)
                {
                    foreach (var vp in mic.VectorParameterValues)
                    {
                        var pName = (vp.ParameterInfo?.Name.Text ?? vp.Name ?? "").ToLowerInvariant();
                        if (string.IsNullOrWhiteSpace(pName) || vp.ParameterValue is null) continue;
                        var lc = vp.ParameterValue.Value;

                        if (!foundEmissive && (pName.Contains("emissive") || pName.Contains("glow")))
                        {
                            var rgb = new Vector3(Math.Max(0f, lc.R), Math.Max(0f, lc.G), Math.Max(0f, lc.B));
                            if (rgb.LengthSquared() > 0.005f)
                            {
                                var strength = MathF.Max(1f, MathF.Max(rgb.X, MathF.Max(rgb.Y, rgb.Z)));
                                builder.WithEmissive(rgb / strength, MathF.Min(strength, 2.5f));
                                foundEmissive = true;
                            }
                        }
                        else if (!foundBaseTexture && !foundBaseColor
                            && (pName.Contains("basecolor") || pName.Contains("diffuse") || pName.Contains("albedo")
                                || pName.Contains("tint") || pName.Contains("metalcolor") || pName.Contains("primarycolor")
                                || pName == "color" || pName.Contains("blade")))
                        {
                            float r = Math.Clamp(lc.R, 0f, 1f);
                            float g = Math.Clamp(lc.G, 0f, 1f);
                            float b = Math.Clamp(lc.B, 0f, 1f);
                            // Skip default neutral pure-white tint unless it's clearly colored/darkened
                            if (r < 0.96f || g < 0.96f || b < 0.96f)
                            {
                                builder.WithBaseColor(new Vector4(r, g, b, 1f));
                                foundBaseColor = true;
                            }
                        }
                    }
                }

                // 3. Scan ScalarParameterValues for Metallic / Roughness
                if (mic.ScalarParameterValues is not null)
                {
                    foreach (var sp in mic.ScalarParameterValues)
                    {
                        var pName = (sp.ParameterInfo?.Name.Text ?? sp.Name ?? "").ToLowerInvariant();
                        if (metallicVal is null && pName.Contains("metal"))
                            metallicVal = Math.Clamp(sp.ParameterValue, 0f, 1f);
                        else if (roughnessVal is null && pName.Contains("rough"))
                            roughnessVal = Math.Clamp(sp.ParameterValue, 0.05f, 1f);
                    }
                }

                // Walk up Parent material instance chain
                if (mic.Parent is not null && !mic.Parent.IsNull && mic.Parent.TryLoad<UMaterialInterface>(out var parentMat) && parentMat is not null)
                    current = parentMat;
                else
                    break;
            }
            else
            {
                break;
            }
        }

        if (metallicVal.HasValue || roughnessVal.HasValue)
        {
            builder.WithMetallicRoughness(metallicVal ?? 0.25f, roughnessVal ?? 0.45f);
        }

        return foundBaseTexture || foundBaseColor;
    }

    private static void ApplyMaterialParamPatch(
        MaterialBuilder builder,
        MaterialParamPatch patch,
        ExportOptions options)
    {
        // Texture parameter overrides (e.g. Diffuse / BaseColor / Albedo / Emissive texture swaps)
        foreach (var (paramName, tex) in patch.TextureParams)
        {
            var lower = paramName.ToLowerInvariant();
            if (lower.Contains("diffuse") || lower.Contains("basecolor") || lower.Contains("albedo") || lower == "texture")
            {
                try
                {
                    var png = MaterialTextureConverter.Encode(new FMaterialTexture(tex), options);
                    if (png is { Length: > 0 })
                    {
                        ImageBuilder img = png;
                        img.Name = tex.Name;
                        builder.WithChannelImage(KnownChannel.BaseColor, img);
                    }
                }
                catch { }
            }
            else if (lower.Contains("emissive"))
            {
                try
                {
                    var png = MaterialTextureConverter.Encode(new FMaterialTexture(tex), options);
                    if (png is { Length: > 0 })
                    {
                        ImageBuilder img = png;
                        img.Name = tex.Name;
                        builder.WithChannelImage(KnownChannel.Emissive, img);
                    }
                }
                catch { }
            }
        }

        // Color parameter overrides (e.g. Blackheart skeleton glow Color, tint colors, clothing colors)
        foreach (var (paramName, col) in patch.ColorParams)
        {
            var lower = paramName.ToLowerInvariant();
            if (lower.Contains("emissive") || lower.Contains("glow") || lower == "color" || lower.Contains("fx"))
            {
                var rgb = new Vector3(Math.Max(0, col.X), Math.Max(0, col.Y), Math.Max(0, col.Z));
                if (rgb.LengthSquared() > 0.001f)
                {
                    var strength = MathF.Max(1f, MathF.Max(rgb.X, MathF.Max(rgb.Y, rgb.Z)));
                    builder.WithEmissive(rgb / strength, MathF.Min(strength, 3.0f));
                }
            }
            else if (lower.Contains("basecolor") || lower.Contains("diffuse") || lower.Contains("tint") || lower.Contains("albedo") || lower.Contains("cloth"))
            {
                var clamped = new Vector4(
                    Math.Clamp(col.X, 0f, 1f),
                    Math.Clamp(col.Y, 0f, 1f),
                    Math.Clamp(col.Z, 0f, 1f),
                    1.0f
                );
                builder.WithBaseColor(clamped);
            }
        }
    }

    private static void PopulateMeshSections<TVertex>(
        IMeshBuilder<MaterialBuilder> builder,
        MeshLodDto<TVertex> lod,
        Dictionary<int, UMaterialInterface> materialOverrides,
        VariantApplicationState? variantState,
        ExportOptions options,
        ExportSession session,
        GltfMaterialFormat materialFormat,
        Dictionary<string, MaterialBuilder> materialCache,
        bool isSkinned) where TVertex : struct, IMeshVertex
    {
        FColor[]? colors = lod.VertexColors is { Length: > 0 } ? lod.VertexColors[0].Colors : null;
        var uvCount = 1 + lod.ExtraUvs.Length;
        var uvList1 = new Vector2[uvCount];
        var uvList2 = new Vector2[uvCount];
        var uvList3 = new Vector2[uvCount];

        for (int i = 0; i < lod.Sections.Length; i++)
        {
            var section = lod.Sections[i];
            var slot = lod.Owner.GetMaterial(section);
            materialOverrides.TryGetValue(section.MaterialIndex, out var overrideMat);

            var mat = BuildPbrMaterial(
                overrideMat,
                slot,
                $"MaterialSlot_{i}",
                variantState,
                options,
                session,
                materialFormat,
                materialCache
            );

            var prim = builder.UsePrimitive(mat);
            for (int j = 0; j < section.NumFaces; j++)
            {
                var idx0 = lod.Indices[section.FirstIndex + j * 3 + 0];
                var idx1 = lod.Indices[section.FirstIndex + j * 3 + 1];
                var idx2 = lod.Indices[section.FirstIndex + j * 3 + 2];

                var vert1 = lod.Vertices[idx0];
                var vert2 = lod.Vertices[idx1];
                var vert3 = lod.Vertices[idx2];

                var v1 = ToGltfVertex(vert1);
                var v2 = ToGltfVertex(vert2);
                var v3 = ToGltfVertex(vert3);

                uvList1[0] = (Vector2)vert1.Uv;
                uvList2[0] = (Vector2)vert2.Uv;
                uvList3[0] = (Vector2)vert3.Uv;
                for (int k = 0; k < lod.ExtraUvs.Length; k++)
                {
                    uvList1[k + 1] = (Vector2)lod.ExtraUvs[k][idx0];
                    uvList2[k + 1] = (Vector2)lod.ExtraUvs[k][idx1];
                    uvList3[k + 1] = (Vector2)lod.ExtraUvs[k][idx2];
                }

                var c1 = new VertexColorXTextureX(uvList1, colors?[idx0], options.ExportMaterials);
                var c2 = new VertexColorXTextureX(uvList2, colors?[idx1], options.ExportMaterials);
                var c3 = new VertexColorXTextureX(uvList3, colors?[idx2], options.ExportMaterials);

                IVertexBuilder a, b, c;
                if (isSkinned && vert1 is SkinnedMeshVertex j1 && vert2 is SkinnedMeshVertex j2 && vert3 is SkinnedMeshVertex j3)
                {
                    var (jv1, jv2, jv3) = Gltf.PrepareVertexJoints(j1, j2, j3);
                    a = new VertexBuilder<VERTEX, VertexColorXTextureX, VertexJoints4>(v1, c1, jv1);
                    b = new VertexBuilder<VERTEX, VertexColorXTextureX, VertexJoints4>(v2, c2, jv2);
                    c = new VertexBuilder<VERTEX, VertexColorXTextureX, VertexJoints4>(v3, c3, jv3);
                }
                else
                {
                    a = new VertexBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>(v1, c1);
                    b = new VertexBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>(v2, c2);
                    c = new VertexBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>(v3, c3);
                }

                prim.AddTriangle(a, b, c);
            }
        }
    }

    private static VERTEX ToGltfVertex<TVertex>(TVertex vert) where TVertex : struct, IMeshVertex
    {
        var pos = (Vector3)Gltf.SwapYZ(vert.Position * UnitScale);
        var norm = (Vector3)Gltf.SwapYZAndNormalize((FVector)vert.Normal);
        if (!float.IsFinite(norm.X) || norm.LengthSquared() < 1e-6f)
            norm = Vector3.UnitY;
        var tang = Gltf.SwapYZAndNormalize((Vector4)vert.Tangent);
        if (!float.IsFinite(tang.X) || float.IsNaN(tang.W))
            tang = new Vector4(1, 0, 0, 1);
        return new VERTEX(pos, norm, tang);
    }

    /// <summary>
    /// Converts Unreal Engine FRotator (Pitch, Yaw, Roll in degrees) to an Unreal FQuat
    /// matching FRotator::Quaternion() so notify RotationOffsets align exactly in glTF space.
    /// </summary>
    private static FQuat RotatorToQuat(FRotator rot)
    {
        const float degToRad = MathF.PI / 180.0f;
        float halfPitch = rot.Pitch * degToRad * 0.5f;
        float halfYaw = rot.Yaw * degToRad * 0.5f;
        float halfRoll = rot.Roll * degToRad * 0.5f;

        float sp = MathF.Sin(halfPitch), cp = MathF.Cos(halfPitch);
        float sy = MathF.Sin(halfYaw), cy = MathF.Cos(halfYaw);
        float sr = MathF.Sin(halfRoll), cr = MathF.Cos(halfRoll);

        float x = cr * sp * sy - sr * cp * cy;
        float y = -cr * sp * cy - sr * cp * sy;
        float z = cr * cp * sy - sr * sp * cy;
        float w = cr * cp * cy + sr * sp * sy;
        return new FQuat(x, y, z, w);
    }

    private static Quaternion ToGltfQuaternion(FQuat q)
    {
        var sq = Gltf.SwapYZ(q);
        var gq = new Quaternion(sq.X, sq.Y, sq.Z, sq.W);
        if (!float.IsFinite(gq.X) || gq.LengthSquared() < 1e-8f)
            return Quaternion.Identity;
        return Quaternion.Normalize(gq);
    }

    /// <summary>
    /// Exports a Fortnite Emote (UAnimMontage / UAnimSequence) to a self-contained binary `.glb`:
    /// - Full UE Mannequin skeleton with stitched multi-segment montage animation keyframes
    /// - ALL spawned 3D props from `FortAnimNotifyState_SpawnProp` (SkeletalMeshProp, StaticMeshProp,
    ///   ActorProp) attached to their exact UE bones/sockets WITH their own synchronized prop animations
    ///   (e.g. bamboo stilts for Stiltin', Claymore sword for Claymore Summon, guitars, chairs, vehicles)
    /// - Embedded `emoteMetadata` in glTF `scene.extras` with timed prop windows AND Niagara/Particle
    ///   VFX descriptors (socket, offset, colors, startTime, duration, template) for real-time Three.js VFX.
    /// </summary>
    /// <summary>
    /// Resiliently converts a UAnimMontage / UAnimComposite / UAnimSequence into a CAnimSet,
    /// isolating individual segments so curve-only / facial / stripped additive segments with
    /// null `CompressedDataStructure` never crash conversion of the primary FullBody animation!
    /// </summary>
    private static (CAnimSet AnimSet, string? Diag) ConvertAnimsResilient(UAnimationAsset animAsset)
    {
        try
        {
            return (animAsset.ConvertAnims(), null);
        }
        catch (Exception topEx) when (animAsset is UAnimMontage or UAnimComposite)
        {
            if (animAsset.Skeleton is null || !animAsset.Skeleton.TryLoad<USkeleton>(out var skeleton) || skeleton is null)
                throw;

            var animSet = new CAnimSet(skeleton);
            var diags = new List<string>();
            if (animAsset is UAnimMontage montage)
            {
                foreach (var slotTrack in montage.SlotAnimTracks)
                {
                    foreach (var segment in slotTrack.AnimTrack.AnimSegments)
                    {
                        if (!segment.AnimReference.TryLoad<UAnimSequence>(out var animSeq) || animSeq is null)
                            continue;
                        try
                        {
                            var subSet = skeleton.ConvertAnims(animSeq);
                            foreach (var seq in subSet.Sequences)
                            {
                                seq.SlotName = slotTrack.SlotName.Text;
                                seq.StartPos = segment.StartPos;
                                seq.AnimEndTime = segment.AnimEndTime;
                                seq.LoopingCount = segment.LoopingCount;
                                animSet.Sequences.Add(seq);
                            }
                        }
                        catch (Exception segEx)
                        {
                            var propNames = string.Join(",", animSeq.Properties.Select(p => p.Name.Text));
                            diags.Add($"{slotTrack.SlotName.Text}:{animSeq.Name}(type={animSeq.ExportType},props=[{propNames}],len={animSeq.SequenceLength},frames={animSeq.NumFrames},codec={animSeq.BoneCodecDDCHandle},settings={animSeq.BoneCompressionSettings?.Name},cds={animSeq.CompressedDataStructure?.GetType().Name},raw={animSeq.CompressedRawDataSize},err={segEx.GetType().Name})");
                        }
                    }
                }
                animSet.TotalAnimTime = montage.CalculateSequenceLength();
            }
            else if (animAsset is UAnimComposite composite)
            {
                foreach (var segment in composite.AnimationTrack.AnimSegments)
                {
                    if (!segment.AnimReference.TryLoad<UAnimSequence>(out var animSeq) || animSeq is null)
                        continue;
                    try
                    {
                        var subSet = skeleton.ConvertAnims(animSeq);
                        foreach (var seq in subSet.Sequences)
                        {
                            seq.StartPos = segment.StartPos;
                            seq.AnimEndTime = segment.AnimEndTime;
                            seq.LoopingCount = segment.LoopingCount;
                            animSet.Sequences.Add(seq);
                        }
                    }
                    catch (Exception segEx)
                    {
                        diags.Add($"{animSeq.Name}(codec={animSeq.BoneCodecDDCHandle},err={segEx.Message})");
                    }
                }
                animSet.TotalAnimTime = composite.AnimationTrack.GetLength();
            }
            return (animSet, diags.Count > 0 ? string.Join(" | ", diags) : topEx.Message);
        }
    }

    private static string? ExportEmoteAnimationWithPropsAndVfx(
        UAnimationAsset animAsset,
        string clipName,
        string outputGlbPath)
    {
        var (animSet, animDiag) = ConvertAnimsResilient(animAsset);
        if (animSet.Sequences.Count == 0)
        {
            return $"animation '{animAsset.Name}' produced zero convertible sequences [{animDiag}]";
        }

        // Collect ALL primary full-body non-additive sequences in chronological montage order
        // Explicitly exclude Facial/Face/Additive slots so facial overlays never hijack body tracks.
        var primarySeqs = animSet.Sequences
            .Where(s => !s.IsAdditive
                && s.NumFrames > 0
                && s.Tracks.Count > 0
                && !(s.SlotName ?? "").Contains("Facial", StringComparison.OrdinalIgnoreCase)
                && !(s.SlotName ?? "").Contains("Face", StringComparison.OrdinalIgnoreCase)
                && !(s.SlotName ?? "").Contains("Additive", StringComparison.OrdinalIgnoreCase))
            .OrderBy(s => (s.SlotName ?? "").Contains("FullBody", StringComparison.OrdinalIgnoreCase) ? 0
                : (s.SlotName ?? "").Contains("Default", StringComparison.OrdinalIgnoreCase) ? 1 : 2)
            .ThenBy(s => s.StartPos)
            .ToList();

        // If there are multiple slots, keep only the dominant slot (usually FullBody or DefaultSlot)
        if (primarySeqs.Count > 1)
        {
            var mainSlot = primarySeqs[0].SlotName;
            var sameSlot = primarySeqs
                .Where(s => string.Equals(s.SlotName, mainSlot, StringComparison.OrdinalIgnoreCase))
                .OrderBy(s => s.StartPos)
                .ToList();
            if (sameSlot.Count > 0) primarySeqs = sameSlot;
        }

        if (primarySeqs.Count == 0)
        {
            var fallbackSeq = animSet.Sequences.FirstOrDefault(s => s.NumFrames > 0 && s.Tracks.Count > 0);
            if (fallbackSeq is null)
                return $"animation '{animAsset.Name}' has no tracks with keyframes";
            primarySeqs.Add(fallbackSeq);
        }

        var refSkeleton = animSet.Skeleton.ReferenceSkeleton;
        var boneInfos = refSkeleton.FinalRefBoneInfo;
        var bonePoses = refSkeleton.FinalRefBonePose;
        int boneCount = Math.Min(boneInfos.Length, bonePoses.Length);
        if (boneCount == 0)
        {
            return $"animation skeleton '{animSet.Skeleton.Name}' has zero bones";
        }

        var sceneBuilder = new SceneBuilder(clipName);
        var armatureRoot = new NodeBuilder($"{clipName}_Skeleton");

        var boneNodes = new NodeBuilder[boneCount];
        var boneByName = new Dictionary<string, NodeBuilder>(StringComparer.OrdinalIgnoreCase);
        var children = new List<int>[boneCount];
        for (int i = 0; i < boneCount; i++) children[i] = [];
        for (int i = 0; i < boneCount; i++)
        {
            int p = boneInfos[i].ParentIndex;
            if (p >= 0 && p < boneCount) children[p].Add(i);
        }

        for (int i = 0; i < boneCount; i++)
        {
            if (boneInfos[i].ParentIndex != -1) continue;
            var stack = new Stack<(int idx, NodeBuilder parent)>();
            stack.Push((i, armatureRoot));
            while (stack.Count > 0)
            {
                var (idx, parentNode) = stack.Pop();
                var pose = bonePoses[idx];
                var rot = ToGltfQuaternion(pose.Rotation);
                var tr = (Vector3)Gltf.SwapYZ(pose.Translation * UnitScale);
                var sc = SanitizeScale((Vector3)Gltf.SwapYZ(pose.Scale3D));
                var bName = boneInfos[idx].Name.Text;

                var node = parentNode
                    .CreateNode(bName)
                    .WithLocalRotation(rot)
                    .WithLocalTranslation(tr)
                    .WithLocalScale(sc);
                boneNodes[idx] = node;
                boneByName[bName] = node;
                foreach (var childIdx in children[idx])
                {
                    stack.Push((childIdx, node));
                }
            }
        }

        // Build USkeleton Sockets lookup (maps socket name -> BoneName + relative transform)
        var socketMap = BuildSocketLookup(animSet.Skeleton);

        // Stitch all montage segments sequentially along time with strict monotonic timestamps,
        // quaternion hemisphere continuity, and facial-bone channel filtering so stylized skins
        // (Kung Fu Panda, Hello Neighbor, etc.) never suffer facial/geometry explosions!
        float totalDuration = 0f;
        float cursorTime = 0f;
        var lastRotTime = new float[boneCount];
        var lastPosTime = new float[boneCount];
        var prevRotQuat = new Quaternion?[boneCount];
        Array.Fill(lastRotTime, -1f);
        Array.Fill(lastPosTime, -1f);

        for (int sIdx = 0; sIdx < primarySeqs.Count; sIdx++)
        {
            var seq = primarySeqs[sIdx];
            float fps = seq.FramesPerSecond > 1.0f ? seq.FramesPerSecond : 30.0f;
            int numFrames = Math.Max(1, seq.NumFrames);
            float segStart = seq.StartPos > cursorTime + 0.01f ? seq.StartPos : cursorTime;
            float availDur = MathF.Max(1f / fps, numFrames / fps);
            float segLen = seq.AnimEndTime > 0.01f
                ? MathF.Min(seq.AnimEndTime, availDur)
                : availDur;
            int step = fps > 45.0f ? 2 : 1;

            int trackLimit = Math.Min(seq.Tracks.Count, boneCount);
            for (int b = 0; b < trackLimit; b++)
            {
                var node = boneNodes[b];
                if (node is null) continue;
                var bName = boneInfos[b].Name.Text;
                if (IsBlockedEmoteAnimBoneName(bName)) continue;

                var track = seq.Tracks[b];
                if (!track.HasKeys()) continue;

                var basePose = bonePoses[b];
                var rotCurve = track.KeyQuat.Length > 0 ? node.UseRotation(clipName) : null;
                var posCurve = track.KeyPos.Length > 0 ? node.UseTranslation(clipName) : null;

                for (int f = 0; f < numFrames; f += step)
                {
                    float localSec = f / fps;
                    if (localSec > segLen + 0.001f) break;
                    float timeSec = segStart + localSec;

                    var q = basePose.Rotation;
                    var p = basePose.Translation;
                    var s = basePose.Scale3D;
                    track.GetBoneTransform(f, numFrames, ref q, ref p, ref s);

                    if (rotCurve is not null && timeSec > lastRotTime[b] + 0.0005f)
                    {
                        var gq = ToGltfQuaternion(q);
                        if (prevRotQuat[b].HasValue && Quaternion.Dot(prevRotQuat[b]!.Value, gq) < 0f)
                        {
                            gq = new Quaternion(-gq.X, -gq.Y, -gq.Z, -gq.W);
                        }
                        prevRotQuat[b] = gq;
                        lastRotTime[b] = timeSec;
                        rotCurve.SetPoint(timeSec, gq);
                    }
                    if (posCurve is not null && timeSec > lastPosTime[b] + 0.0005f)
                    {
                        var gp = (Vector3)Gltf.SwapYZ(p * UnitScale);
                        if (float.IsFinite(gp.X) && float.IsFinite(gp.Y) && float.IsFinite(gp.Z))
                        {
                            lastPosTime[b] = timeSec;
                            posCurve.SetPoint(timeSec, gp);
                        }
                    }
                }
            }

            cursorTime = segStart + segLen;
            totalDuration = MathF.Max(totalDuration, cursorTime);
        }

        // Attach tiny transparent skinned anchor bound to character bones so GLTFLoader creates real THREE.Bone nodes
        var proxyMesh = new MeshBuilder<VertexPosition, VertexEmpty, VertexJoints4>($"{clipName}_SkeletonAnchor");
        var proxyMat = new MaterialBuilder("TransparentAnchor")
            .WithBaseColor(new Vector4(0, 0, 0, 0))
            .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
        var prim = proxyMesh.UsePrimitive(proxyMat);
        var j0 = new VertexJoints4(0);
        prim.AddTriangle(
            new VertexBuilder<VertexPosition, VertexEmpty, VertexJoints4>(new VertexPosition(0, 0, 0), default, j0),
            new VertexBuilder<VertexPosition, VertexEmpty, VertexJoints4>(new VertexPosition(0.0001f, 0, 0), default, j0),
            new VertexBuilder<VertexPosition, VertexEmpty, VertexJoints4>(new VertexPosition(0, 0.0001f, 0), default, j0)
        );
        var validJoints = boneNodes.Where(n => n is not null).ToArray();
        sceneBuilder.AddSkinnedMesh(proxyMesh, Matrix4x4.Identity, validJoints);

        // Extract Emote Props & VFX from UAnimMontage.Notifies!
        var propsMeta = new JsonArray();
        var vfxMeta = new JsonArray();

        if (animAsset.TryGetValue(out FStructFallback[] notifies, "Notifies") && notifies is not null && notifies.Length > 0)
        {
            var meshExportOpts = new ExportOptions(
                meshFormat: EMeshFormat.Gltf2,
                meshQuality: EMeshQuality.Highest,
                textureFormat: ETextureFormat.Png,
                exportMaterials: true,
                exportMorphTargets: false
            );
            var exportSession = new ExportSession(meshExportOpts);
            var matFormat = new GltfMaterialFormat(meshExportOpts, exportSession);
            var matCache = new Dictionary<string, MaterialBuilder>(StringComparer.OrdinalIgnoreCase);

            int propIdx = 0;
            foreach (var notify in notifies)
            {
                float startTime = ExtractNotifyStartTime(notify);
                float duration = 0f;
                notify.TryGetValue(out duration, "Duration");
                if (duration <= 0.01f) duration = MathF.Max(0.4f, totalDuration - startTime);

                UObject? target = null;
                if (notify.TryGetValue(out FPackageIndex stateRef, "NotifyStateClass") && !stateRef.IsNull)
                    stateRef.TryLoad(out target);
                else if (notify.TryGetValue(out FPackageIndex notifyRef, "Notify") && !notifyRef.IsNull)
                    notifyRef.TryLoad(out target);

                if (target is null) continue;
                var typeName = target.ExportType;

                // Skip audio notifies
                if (typeName.Contains("Sound", StringComparison.OrdinalIgnoreCase)
                    || typeName.Contains("Audio", StringComparison.OrdinalIgnoreCase)
                    || typeName.Contains("Music", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                // A. Emote Props (`FortAnimNotifyState_SpawnProp`, `SpawnProp`, etc.)
                if (typeName.Contains("SpawnProp", StringComparison.OrdinalIgnoreCase))
                {
                    var propParts = new List<ResolvedMeshPart>();
                    var seenPropMeshes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    var notifyOverrides = ExtractMaterialOverrides(target);

                    if (TryLoadReferencedObject<USkeletalMesh>(target, "SkeletalMeshProp", out var skProp)
                        && skProp is not null && !IsPlaceholderEmptyMesh(skProp.Name))
                    {
                        seenPropMeshes.Add(skProp.GetPathName());
                        propParts.Add(new ResolvedMeshPart(skProp.Name, "prop", 0, skProp, null, new(notifyOverrides)));
                    }
                    if (TryLoadReferencedObject<UStaticMesh>(target, "StaticMeshProp", out var stProp)
                        && stProp is not null && !IsPlaceholderEmptyMesh(stProp.Name)
                        && seenPropMeshes.Add(stProp.GetPathName()))
                    {
                        propParts.Add(new ResolvedMeshPart(stProp.Name, "prop", 1, null, stProp, new(notifyOverrides)));
                    }
                    if (propParts.Count == 0 && TryLoadReferencedObject<UObject>(target, "ActorProp", out var actorProp) && actorProp is not null)
                    {
                        ExtractMeshesFromBlueprint(actorProp, propParts, seenPropMeshes);
                    }

                    if (propParts.Count == 0) continue;

                    string socketName = "root";
                    if (target.TryGetValue(out FName sn, "SocketName") && !string.IsNullOrWhiteSpace(sn.Text) && sn.Text != "None")
                        socketName = sn.Text;

                    Vector3 locOff = Vector3.Zero;
                    if (target.TryGetValue(out FVector lv, "LocationOffset"))
                        locOff = (Vector3)Gltf.SwapYZ(lv * UnitScale);

                    Quaternion rotOff = Quaternion.Identity;
                    if (target.TryGetValue(out FRotator rv, "RotationOffset"))
                        rotOff = ToGltfQuaternion(RotatorToQuat(rv));

                    Vector3 scaleOff = Vector3.One;
                    if (target.TryGetValue(out FVector sv, "Scale"))
                        scaleOff = SanitizeScale((Vector3)Gltf.SwapYZ(sv));

                    // Resolve parent character bone (+ any USkeleton socket offset)
                    var (parentBoneNode, resolvedBoneName, extraLoc, extraRot, extraScale) =
                        ResolveSocketToBoneNode(socketName, boneByName, socketMap, armatureRoot);

                    string propNodeName = $"EMOTE_PROP_{propIdx}__{resolvedBoneName}";
                    var propMountNode = parentBoneNode
                        .CreateNode(propNodeName)
                        .WithLocalTranslation(extraLoc + Vector3.Transform(locOff, extraRot))
                        .WithLocalRotation(Quaternion.Normalize(extraRot * rotOff))
                        .WithLocalScale(SanitizeScale(extraScale * scaleOff));

                    // Optional synchronized prop animation (e.g. Stiltin' bamboo stilts, Claymore sword!)
                    CAnimSequence? propAnimSeq = null;
                    if (TryLoadReferencedObject<UAnimationAsset>(target, "SkeletalMeshPropAnimation", out var propAnimAsset)
                        && propAnimAsset is not null)
                    {
                        try
                        {
                            var (pSet, _) = ConvertAnimsResilient(propAnimAsset);
                            propAnimSeq = pSet.Sequences.FirstOrDefault(s => s.NumFrames > 0 && s.Tracks.Count > 0);
                        }
                        catch { }
                    }

                    int exportedPropMeshes = 0;
                    foreach (var pp in propParts)
                    {
                        try
                        {
                            if (pp.SkeletalMesh is not null)
                            {
                                using var pDto = new SkeletalMeshDto(pp.SkeletalMesh, meshExportOpts);
                                if (pDto.LODs.Count == 0) continue;

                                var propPrefix = $"prop{propIdx}__";
                                var propBones = new Dictionary<string, NodeBuilder>(StringComparer.OrdinalIgnoreCase);
                                var propJoints = MergeSkeletonBones(pDto.Bones, propMountNode, propBones, propPrefix);

                                // Sample synchronized prop bone keyframes onto the SAME clip timeline!
                                if (propAnimSeq is not null)
                                {
                                    ApplyPropAnimationToNodes(propAnimSeq, pDto.Bones, propJoints, clipName, startTime, duration);
                                }

                                var pMeshBuilder = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexJoints4>($"{propNodeName}_{pp.Name}");
                                PopulateMeshSections(
                                    pMeshBuilder,
                                    pDto.LODs[0],
                                    pp.MaterialOverrides,
                                    null,
                                    meshExportOpts,
                                    exportSession,
                                    matFormat,
                                    matCache,
                                    isSkinned: true
                                );

                                // CRITICAL: Pass propMountNode.WorldMatrix (NOT Identity!) so SharpGLTF computes
                                // IBM = Inverse(propMountWorld * propBone) * propMountWorld = Inverse(propBone),
                                // keeping the prop locked 100% onto the hand/weapon socket with exact orientation!
                                sceneBuilder.AddSkinnedMesh(pMeshBuilder, propMountNode.WorldMatrix, propJoints);
                                exportedPropMeshes++;
                            }
                            else if (pp.StaticMesh is not null)
                            {
                                using var pDto = new StaticMeshDto(pp.StaticMesh, meshExportOpts);
                                if (pDto.LODs.Count == 0) continue;

                                var pMeshBuilder = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>($"{propNodeName}_{pp.Name}");
                                PopulateMeshSections(
                                    pMeshBuilder,
                                    pDto.LODs[0],
                                    pp.MaterialOverrides,
                                    null,
                                    meshExportOpts,
                                    exportSession,
                                    matFormat,
                                    matCache,
                                    isSkinned: false
                                );

                                sceneBuilder.AddRigidMesh(pMeshBuilder, propMountNode);
                                exportedPropMeshes++;
                            }
                        }
                        catch { }
                    }

                    if (exportedPropMeshes > 0)
                    {
                        propsMeta.Add(new JsonObject
                        {
                            ["nodeName"] = propNodeName,
                            ["propName"] = propParts[0].Name,
                            ["socketName"] = resolvedBoneName,
                            ["originalSocket"] = socketName,
                            ["startTime"] = MathF.Round(startTime, 3),
                            ["duration"] = MathF.Round(duration, 3),
                            ["hasPropAnim"] = propAnimSeq is not null
                        });
                        propIdx++;
                    }
                }
                // B. Timed Niagara / Cascade VFX Notifies
                else if (typeName.Contains("Niagara", StringComparison.OrdinalIgnoreCase)
                    || typeName.Contains("Particle", StringComparison.OrdinalIgnoreCase))
                {
                    string templateName = "";
                    foreach (var tProp in new[] { "Template", "PSTemplate", "NiagaraSystem", "SystemTemplate" })
                    {
                        if (target.TryGetValue(out FPackageIndex tPkg, tProp) && !tPkg.IsNull)
                        {
                            templateName = tPkg.Name;
                            break;
                        }
                        if (target.TryGetValue(out FSoftObjectPath tSoft, tProp) && !string.IsNullOrWhiteSpace(tSoft.AssetPathName.Text))
                        {
                            templateName = Path.GetFileNameWithoutExtension(NormalizeAssetObjectPath(tSoft.AssetPathName.Text));
                            break;
                        }
                    }

                    string socketName = "root";
                    if (target.TryGetValue(out FName sn, "SocketName") && !string.IsNullOrWhiteSpace(sn.Text) && sn.Text != "None")
                        socketName = sn.Text;

                    var (_, resolvedBoneName, extraLoc, _, _) =
                        ResolveSocketToBoneNode(socketName, boneByName, socketMap, armatureRoot);

                    Vector3 locOff = extraLoc;
                    if (target.TryGetValue(out FVector lv, "LocationOffset"))
                        locOff += (Vector3)Gltf.SwapYZ(lv * UnitScale);

                    float sizeMult = 1.0f;
                    target.TryGetValue(out sizeMult, "SizeMultiplier");
                    if (!float.IsFinite(sizeMult) || sizeMult <= 0.05f) sizeMult = 1.0f;

                    float countMult = 1.0f;
                    target.TryGetValue(out countMult, "SpawnCountMultiplier");
                    if (!float.IsFinite(countMult) || countMult <= 0.05f) countMult = 1.0f;

                    string? colorA = TryReadHexColor(target, "ColorA") ?? TryReadHexColor(target, "Color") ?? TryReadHexColor(target, "PrimaryColor");
                    string? colorB = TryReadHexColor(target, "ColorB") ?? TryReadHexColor(target, "SecondaryColor");
                    string? colorC = TryReadHexColor(target, "ColorC");

                    vfxMeta.Add(new JsonObject
                    {
                        ["name"] = target.Name,
                        ["templateName"] = string.IsNullOrWhiteSpace(templateName) ? typeName : templateName,
                        ["socketName"] = resolvedBoneName,
                        ["locationOffset"] = new JsonArray(
                            MathF.Round(locOff.X, 4),
                            MathF.Round(locOff.Y, 4),
                            MathF.Round(locOff.Z, 4)
                        ),
                        ["startTime"] = MathF.Round(startTime, 3),
                        ["duration"] = MathF.Round(duration, 3),
                        ["sizeMultiplier"] = MathF.Round(sizeMult, 3),
                        ["spawnCountMultiplier"] = MathF.Round(countMult, 3),
                        ["colorA"] = colorA,
                        ["colorB"] = colorB,
                        ["colorC"] = colorC
                    });
                }
            }
        }

        // Embed emote props & VFX timeline metadata inside glTF scene.extras so Three.js reads it automatically
        sceneBuilder.Extras = new JsonObject
        {
            ["emoteMetadata"] = new JsonObject
            {
                ["version"] = 2,
                ["duration"] = MathF.Round(totalDuration, 3),
                ["props"] = propsMeta,
                ["vfx"] = vfxMeta
            }
        };

        var model = sceneBuilder.ToGltf2();
        model.SaveGLB(outputGlbPath);
        return null;
    }

    private static float ExtractNotifyStartTime(FStructFallback notify)
    {
        foreach (var p in notify.Properties)
        {
            if (p.Name.Text.Equals("LinkValue", StringComparison.OrdinalIgnoreCase) && p.Tag?.GenericValue is not null)
            {
                try
                {
                    float v = Convert.ToSingle(p.Tag.GenericValue);
                    if (float.IsFinite(v) && v >= 0f) return v;
                }
                catch { }
            }
        }
        if (notify.TryGetValue(out float segBegin, "SegmentBeginTime") && float.IsFinite(segBegin) && segBegin >= 0f)
            return segBegin;
        return 0f;
    }

    private static string? TryReadHexColor(UObject obj, string propName)
    {
        if (obj.TryGetValue(out FLinearColor lc, propName))
        {
            int r = (int)Math.Clamp(lc.R * 255f, 0, 255);
            int g = (int)Math.Clamp(lc.G * 255f, 0, 255);
            int b = (int)Math.Clamp(lc.B * 255f, 0, 255);
            return $"#{r:X2}{g:X2}{b:X2}";
        }
        if (obj.TryGetValue(out FColor c, propName))
        {
            return $"#{c.R:X2}{c.G:X2}{c.B:X2}";
        }
        return null;
    }

    private static Dictionary<string, SocketBindingInfo> BuildSocketLookup(USkeleton skeleton)
    {
        var map = new Dictionary<string, SocketBindingInfo>(StringComparer.OrdinalIgnoreCase);
        if (skeleton.Sockets is null) return map;

        foreach (var sockRef in skeleton.Sockets)
        {
            if (sockRef.IsNull) continue;
            try
            {
                if (!sockRef.TryLoad(out var sObj) || sObj is null) continue;
                if (!sObj.TryGetValue(out FName sockName, "SocketName") || string.IsNullOrWhiteSpace(sockName.Text))
                    continue;
                if (!sObj.TryGetValue(out FName boneName, "BoneName") || string.IsNullOrWhiteSpace(boneName.Text))
                    continue;

                Vector3 relLoc = Vector3.Zero;
                if (sObj.TryGetValue(out FVector lv, "RelativeLocation"))
                    relLoc = (Vector3)Gltf.SwapYZ(lv * UnitScale);

                Quaternion relRot = Quaternion.Identity;
                if (sObj.TryGetValue(out FRotator rv, "RelativeRotation"))
                    relRot = ToGltfQuaternion(RotatorToQuat(rv));

                Vector3 relScale = Vector3.One;
                if (sObj.TryGetValue(out FVector sv, "RelativeScale"))
                    relScale = SanitizeScale((Vector3)Gltf.SwapYZ(sv));

                map[sockName.Text] = new SocketBindingInfo(boneName.Text, relLoc, relRot, relScale);
            }
            catch { }
        }
        return map;
    }

    private static (NodeBuilder Node, string BoneName, Vector3 ExtraLoc, Quaternion ExtraRot, Vector3 ExtraScale)
        ResolveSocketToBoneNode(
            string socketName,
            Dictionary<string, NodeBuilder> boneByName,
            Dictionary<string, SocketBindingInfo> socketMap,
            NodeBuilder fallbackRoot)
    {
        if (boneByName.TryGetValue(socketName, out var directBone))
        {
            return (directBone, directBone.Name, Vector3.Zero, Quaternion.Identity, Vector3.One);
        }
        if (socketMap.TryGetValue(socketName, out var sockInfo)
            && boneByName.TryGetValue(sockInfo.BoneName, out var mappedBone))
        {
            return (mappedBone, mappedBone.Name, sockInfo.RelativeTranslationGltf, sockInfo.RelativeRotationGltf, sockInfo.RelativeScaleGltf);
        }
        if (boneByName.TryGetValue("root", out var rootBone))
        {
            return (rootBone, "root", Vector3.Zero, Quaternion.Identity, Vector3.One);
        }
        return (fallbackRoot, "root", Vector3.Zero, Quaternion.Identity, Vector3.One);
    }

    private static void ApplyPropAnimationToNodes(
        CAnimSequence propSeq,
        IReadOnlyList<MeshBoneDto> propBones,
        NodeBuilder[] propJoints,
        string clipName,
        float startTimeOffset,
        float maxDuration)
    {
        var animRef = propSeq.Skeleton.ReferenceSkeleton;
        var animBoneInfos = animRef.FinalRefBoneInfo;
        var animBonePoses = animRef.FinalRefBonePose;

        // Map prop mesh bone name -> prop animation skeleton track index
        var animIdxByName = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < animBoneInfos.Length && i < propSeq.Tracks.Count; i++)
        {
            animIdxByName[animBoneInfos[i].Name.Text] = i;
        }

        float fps = propSeq.FramesPerSecond > 1.0f ? propSeq.FramesPerSecond : 30.0f;
        int numFrames = Math.Max(1, propSeq.NumFrames);
        int step = fps > 45.0f ? 2 : 1;

        for (int b = 0; b < propBones.Count && b < propJoints.Length; b++)
        {
            if (!animIdxByName.TryGetValue(propBones[b].Name, out int trackIdx)) continue;
            var track = propSeq.Tracks[trackIdx];
            if (!track.HasKeys()) continue;

            var node = propJoints[b];
            var basePose = trackIdx < animBonePoses.Length ? animBonePoses[trackIdx] : propBones[b].Transform;
            var rotCurve = track.KeyQuat.Length > 0 ? node.UseRotation(clipName) : null;
            var posCurve = track.KeyPos.Length > 0 ? node.UseTranslation(clipName) : null;

            for (int f = 0; f < numFrames; f += step)
            {
                float localSec = f / fps;
                if (maxDuration > 0.05f && localSec > maxDuration + 0.05f) break;
                float timeSec = startTimeOffset + localSec;

                var q = basePose.Rotation;
                var p = basePose.Translation;
                var s = basePose.Scale3D;
                track.GetBoneTransform(f, numFrames, ref q, ref p, ref s);

                if (rotCurve is not null)
                    rotCurve.SetPoint(timeSec, ToGltfQuaternion(q));
                if (posCurve is not null)
                {
                    var gp = (Vector3)Gltf.SwapYZ(p * UnitScale);
                    if (float.IsFinite(gp.X) && float.IsFinite(gp.Y) && float.IsFinite(gp.Z))
                        posCurve.SetPoint(timeSec, gp);
                }
            }
        }
    }

    // =========================================================================
    // Original Fortnite Game Audio Extraction (`export-audio`)
    // Resolves USoundWave / USoundCue / UMetaSoundSource from Emotes, Music Packs,
    // Pickaxes, Gliders, Toys, Backpacks, and Skins — strictly game-native audio.
    // =========================================================================

    private sealed record DiscoveredSoundWave(
        USoundWave Wave,
        string Role,
        string Label,
        float StartTime,
        bool Looping
    );

    private static int HandleExportAudio(BridgeRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.AssetPath) || string.IsNullOrWhiteSpace(req.OutputDir))
        {
            return Fail("assetPath and outputDir are required for export-audio");
        }

        Directory.CreateDirectory(req.OutputDir);
        using var provider = OpenProvider(req, loadMappings: true, enableOnDemand: true);
        provider.LoadVirtualPaths();
        var rootObj = LoadRequestedObject(provider, req.AssetPath);
        if (rootObj is null)
        {
            WriteJson(new { ok = false, error = $"asset not found in mounted paks: {req.AssetPath}" });
            return 0;
        }

        var discovered = CollectCosmeticSoundWaves(provider, rootObj);
        if (discovered.Count == 0)
        {
            WriteJson(new
            {
                ok = true,
                tracks = Array.Empty<object>(),
                reason = $"no sound assets referenced by '{rootObj.Name}' ({rootObj.ExportType})"
            });
            return 0;
        }

        // Order emote/cosmetic audio deterministically: Intro/Start/In -> Loop/LP/Main -> Out/Close -> SFX
        discovered.Sort((a, b) =>
        {
            int cmp = SoundSortRank(a).CompareTo(SoundSortRank(b));
            if (cmp != 0) return cmp;
            return a.StartTime.CompareTo(b.StartTime);
        });

        var exportedRecords = new List<ExportedAudioRecord>();
        int idx = 0;
        foreach (var item in discovered)
        {
            try
            {
                item.Wave.Decode(true, out var fmt, out var rawBytes);
                if (rawBytes is null || rawBytes.Length < 16)
                    continue;

                var fmtUpper = (fmt ?? "").Trim().ToUpperInvariant();
                float duration = 0f;
                item.Wave.TryGetValue(out duration, "Duration");

                var safeWaveName = SanitizeFileName(item.Wave.Name);
                var ext = fmtUpper switch
                {
                    "WAV" or "PCM" => "wav",
                    "OGG" or "VORBIS" => "ogg",
                    "OPUS" => "opus",
                    "BINKA" => "binka",
                    "RADA" => "rada",
                    "WEM" => "wem",
                    _ => string.IsNullOrEmpty(fmtUpper) ? "bin" : fmtUpper.ToLowerInvariant()
                };

                var outFile = Path.Combine(req.OutputDir, $"{idx + 1:D2}_{safeWaveName}.{ext}");
                File.WriteAllBytes(outFile, rawBytes);

                // Convert proprietary UE5 RADA / BINKA / OPUS / ADPCM streams to standard playable WAV
                string finalPath = outFile;
                string finalFormat = ext;
                if (ext is "binka" or "rada" or "opus" or "adpcm" or "wem")
                {
                    var wavPath = Path.Combine(req.OutputDir, $"{idx + 1:D2}_{safeWaveName}.wav");
                    if (TryConvertRawAudioToWav(outFile, ext, wavPath))
                    {
                        finalPath = wavPath;
                        finalFormat = "wav";
                        try { File.Delete(outFile); } catch { }
                    }
                }

                if (finalFormat == "wav" && duration <= 0.01f)
                {
                    duration = ReadWavDurationSeconds(finalPath);
                }

                exportedRecords.Add(new ExportedAudioRecord(
                    item.Wave.Name,
                    FormatSpanishSoundLabel(item.Wave.Name, item.Role, item.Label),
                    item.Role,
                    finalFormat,
                    fmtUpper,
                    finalPath,
                    duration,
                    item.StartTime,
                    item.Looping,
                    new FileInfo(finalPath).Length
                ));
                idx++;
                if (idx >= 8) break;
            }
            catch
            {
                // Skip unreadable/streamed-only sound waves
            }
        }

        // For emotes with Intro/Start + Loop/LP or timed In/Out WAV tracks, synthesize a seamless
        // bit-exact master timeline WAV (mixing only the original game PCM frames!) so animation + audio
        // stay 100% frame-accurate from t=0!
        bool isEmoteOrToy = rootObj.ExportType.Contains("DanceItemDefinition", StringComparison.OrdinalIgnoreCase)
            || rootObj.ExportType.Contains("ToyItemDefinition", StringComparison.OrdinalIgnoreCase);
        if (isEmoteOrToy && exportedRecords.Count >= 2)
        {
            var wavTracks = exportedRecords.Where(t => t.Format == "wav").ToList();
            if (wavTracks.Count >= 2)
            {
                var masterPath = Path.Combine(req.OutputDir, "00_emote_master.wav");
                var masterDur = TryStitchOrMixEmoteWavMaster(wavTracks, masterPath);
                if (masterDur > 0.05f && File.Exists(masterPath))
                {
                    exportedRecords.Insert(0, new ExportedAudioRecord(
                        $"{rootObj.Name}_Master",
                        "Audio completo del baile",
                        "emote_master",
                        "wav",
                        "RADA",
                        masterPath,
                        masterDur,
                        0f,
                        true,
                        new FileInfo(masterPath).Length
                    ));
                }
            }
        }

        var exportedTracks = exportedRecords.Select(r => new
        {
            name = r.Name,
            label = r.Label,
            role = r.Role,
            format = r.Format,
            originalFormat = r.OriginalFormat,
            audioPath = r.AudioPath,
            duration = r.Duration,
            startTime = r.StartTime,
            looping = r.Looping,
            bytes = r.Bytes
        }).ToList();

        WriteJson(new
        {
            ok = true,
            tracks = exportedTracks,
            totalDiscovered = discovered.Count
        });
        return 0;
    }

    private sealed record ExportedAudioRecord(
        string Name,
        string Label,
        string Role,
        string Format,
        string OriginalFormat,
        string AudioPath,
        float Duration,
        float StartTime,
        bool Looping,
        long Bytes
    );

    private static int SoundSortRank(DiscoveredSoundWave s)
    {
        var n = s.Wave.Name.ToLowerInvariant();
        if (n.Contains("_intro") || n.EndsWith("_start") || n.Contains("_start_") || n.EndsWith("_in") || n.Contains("_in_")) return 0;
        if (n.Contains("_loop") || n.EndsWith("_lp") || n.Contains("_lp_") || s.Role == "music") return 1;
        if (n.Contains("_out") || n.Contains("_outro") || n.Contains("_end") || s.Role == "close") return 2;
        if (s.Role is "open" or "equip" or "emote_music") return 3;
        if (s.Role is "swing" or "impact") return 4;
        return 5;
    }

    private static string FormatSpanishSoundLabel(string waveName, string role, string fallbackLabel)
    {
        var n = waveName.ToLowerInvariant();
        if (role == "music") return "Música del lobby";
        if (role == "open") return "Despliegue";
        if (role == "close") return "Cierre";
        if (role == "loop") return "Planeo (bucle)";
        if (role == "equip") return "Equipar";
        if (n.Contains("_intro") || n.EndsWith("_start")) return "Intro";
        if (n.Contains("_loop") || n.EndsWith("_lp")) return "Bucle principal";
        if (n.EndsWith("_in") || n.Contains("_in_")) return "Entrada / Activación";
        if (n.EndsWith("_out") || n.Contains("_outro")) return "Salida / Cierre";
        if (n.Contains("swing")) return "Golpe / Swing";
        if (n.Contains("impact")) return "Impacto";
        if (n.Contains("equip")) return "Equipar";
        if (n.Contains("open")) return "Despliegue";
        if (n.Contains("close")) return "Cierre";
        return fallbackLabel;
    }

    private static float ReadWavDurationSeconds(string wavPath)
    {
        try
        {
            using var fs = File.OpenRead(wavPath);
            using var br = new BinaryReader(fs);
            if (fs.Length < 44) return 0f;
            fs.Seek(28, SeekOrigin.Begin);
            int byteRate = br.ReadInt32();
            if (byteRate <= 0) return 0f;
            return (float)(fs.Length - 44) / byteRate;
        }
        catch { return 0f; }
    }

    private static bool TryReadPcm16Wav(string path, out short[] samples, out int sampleRate, out int channels)
    {
        samples = Array.Empty<short>();
        sampleRate = 0;
        channels = 0;
        try
        {
            var bytes = File.ReadAllBytes(path);
            if (bytes.Length < 44) return false;
            if (bytes[0] != 'R' || bytes[1] != 'I' || bytes[2] != 'F' || bytes[3] != 'F') return false;
            int audioFmt = BitConverter.ToInt16(bytes, 20);
            channels = BitConverter.ToInt16(bytes, 22);
            sampleRate = BitConverter.ToInt32(bytes, 24);
            int bitsPerSample = BitConverter.ToInt16(bytes, 34);
            if (audioFmt != 1 || bitsPerSample != 16 || channels is < 1 or > 2 || sampleRate < 8000)
                return false;

            // Locate "data" chunk cleanly
            int offset = 12;
            int dataOffset = -1;
            int dataSize = 0;
            while (offset + 8 <= bytes.Length)
            {
                string chunkId = System.Text.Encoding.ASCII.GetString(bytes, offset, 4);
                int chunkSize = BitConverter.ToInt32(bytes, offset + 4);
                if (chunkId == "data")
                {
                    dataOffset = offset + 8;
                    dataSize = Math.Min(chunkSize, bytes.Length - dataOffset);
                    break;
                }
                offset += 8 + chunkSize + (chunkSize & 1);
            }
            if (dataOffset < 0 || dataSize <= 0) return false;

            int count = dataSize / 2;
            samples = new short[count];
            System.Buffer.BlockCopy(bytes, dataOffset, samples, 0, count * 2);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static void WritePcm16Wav(string path, short[] samples, int sampleRate, int channels)
    {
        int dataBytes = samples.Length * 2;
        using var fs = File.Create(path);
        using var bw = new BinaryWriter(fs);
        bw.Write(System.Text.Encoding.ASCII.GetBytes("RIFF"));
        bw.Write(36 + dataBytes);
        bw.Write(System.Text.Encoding.ASCII.GetBytes("WAVE"));
        bw.Write(System.Text.Encoding.ASCII.GetBytes("fmt "));
        bw.Write(16);
        bw.Write((short)1); // PCM
        bw.Write((short)channels);
        bw.Write(sampleRate);
        bw.Write(sampleRate * channels * 2);
        bw.Write((short)(channels * 2));
        bw.Write((short)16);
        bw.Write(System.Text.Encoding.ASCII.GetBytes("data"));
        bw.Write(dataBytes);
        var raw = new byte[dataBytes];
        System.Buffer.BlockCopy(samples, 0, raw, 0, dataBytes);
        bw.Write(raw);
    }

    private static float TryStitchOrMixEmoteWavMaster(List<ExportedAudioRecord> wavTracks, string outputPath)
    {
        try
        {
            // Check if tracks have non-zero staggered startTimes (e.g. In @ 0s, Out @ 4.87s) vs Intro + Loop
            bool hasStaggeredStarts = wavTracks.Any(t => t.StartTime > 0.15f);
            var loaded = new List<(ExportedAudioRecord Rec, short[] Samples, int Rate, int Channels)>();
            int refRate = 0;
            int refChannels = 0;

            foreach (var tr in wavTracks)
            {
                if (!TryReadPcm16Wav(tr.AudioPath, out var pcm, out int rate, out int ch))
                    continue;
                if (refRate == 0)
                {
                    refRate = rate;
                    refChannels = ch;
                }
                else if (rate != refRate || ch != refChannels)
                {
                    continue;
                }
                loaded.Add((tr, pcm, rate, ch));
            }
            if (loaded.Count < 2 || refRate == 0) return 0f;

            // Cap stitched master at 60s to keep memory small
            int maxFrames = refRate * 60;

            if (!hasStaggeredStarts)
            {
                // Sequential Intro/Start -> Loop/LP concatenation!
                // Guard against concatenating unrelated identical-length variations: only concat when
                // first track is Intro/Start/In and second is Loop/LP/Out!
                var first = loaded[0];
                var second = loaded[1];
                var n0 = first.Rec.Name.ToLowerInvariant();
                var n1 = second.Rec.Name.ToLowerInvariant();
                bool isIntroLoopPair =
                    (n0.Contains("_intro") || n0.EndsWith("_start") || n0.Contains("_start_") || n0.EndsWith("_in"))
                    && (n1.Contains("_loop") || n1.EndsWith("_lp") || n1.Contains("_lp_") || n1.EndsWith("_out"));
                if (!isIntroLoopPair) return 0f;

                int totalSamples = Math.Min(first.Samples.Length + second.Samples.Length, maxFrames * refChannels);
                var combined = new short[totalSamples];
                int copy1 = Math.Min(first.Samples.Length, totalSamples);
                Array.Copy(first.Samples, 0, combined, 0, copy1);
                int copy2 = Math.Min(second.Samples.Length, totalSamples - copy1);
                if (copy2 > 0) Array.Copy(second.Samples, 0, combined, copy1, copy2);

                WritePcm16Wav(outputPath, combined, refRate, refChannels);
                return (float)(totalSamples / refChannels) / refRate;
            }
            else
            {
                // Timeline-accurate PCM mix of timed notifies (e.g. Claymore Summon In@0s + Out@4.87s, Basketball Pass + Shoot)
                int totalFrames = 0;
                foreach (var item in loaded)
                {
                    int startFrame = (int)MathF.Round(MathF.Max(0f, item.Rec.StartTime) * refRate);
                    int endFrame = startFrame + (item.Samples.Length / refChannels);
                    if (endFrame > totalFrames) totalFrames = endFrame;
                }
                totalFrames = Math.Min(totalFrames, maxFrames);
                if (totalFrames <= 0) return 0f;

                var mixBuf = new int[totalFrames * refChannels];
                foreach (var item in loaded)
                {
                    int startSample = (int)MathF.Round(MathF.Max(0f, item.Rec.StartTime) * refRate) * refChannels;
                    int len = Math.Min(item.Samples.Length, mixBuf.Length - startSample);
                    for (int i = 0; i < len; i++)
                    {
                        mixBuf[startSample + i] += item.Samples[i];
                    }
                }

                var outPcm = new short[mixBuf.Length];
                for (int i = 0; i < mixBuf.Length; i++)
                {
                    outPcm[i] = (short)Math.Clamp(mixBuf[i], short.MinValue, short.MaxValue);
                }
                WritePcm16Wav(outputPath, outPcm, refRate, refChannels);
                return (float)totalFrames / refRate;
            }
        }
        catch
        {
            return 0f;
        }
    }

    private static List<DiscoveredSoundWave> CollectCosmeticSoundWaves(DefaultFileProvider provider, UObject rootObj)
    {
        var results = new List<DiscoveredSoundWave>();
        var seenWavePaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var visitedObjects = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void AddSoundObject(UObject? soundObj, string role, string label, float startTime, bool looping, int depth = 0)
        {
            if (soundObj is null || depth > 5 || results.Count >= 12) return;
            var objKey = $"{soundObj.GetPathName()}@{role}";
            if (!visitedObjects.Add(objKey)) return;

            // Direct USoundWave (excluding pure procedural subclasses without audio chunks)
            if (soundObj is USoundWave sw && soundObj is not USoundWaveProcedural)
            {
                var waveKey = sw.GetPathName();
                if (seenWavePaths.Add(waveKey))
                {
                    bool isLoop = looping;
                    if (sw.TryGetValue(out bool bLoop, "bLooping") && bLoop) isLoop = true;
                    results.Add(new DiscoveredSoundWave(sw, role, label, startTime, isLoop));
                }
                return;
            }

            // USoundCue: inspect WavePlayer exports inside cue package + FirstNode graph
            if (soundObj is USoundCue cue)
            {
                if (cue.Owner is not null)
                {
                    foreach (var exp in cue.Owner.GetExports())
                    {
                        if (exp is USoundNodeWavePlayer wp)
                        {
                            USoundWave? loadedWave = null;
                            if (wp.SoundWave is not null && !wp.SoundWave.IsNull)
                            {
                                try { if (wp.SoundWave.TryLoad<USoundWave>(out var w)) loadedWave = w; } catch { }
                            }
                            if (loadedWave is null && !string.IsNullOrWhiteSpace(wp.SoundWaveAssetPtr.AssetPathName.Text))
                            {
                                try { if (wp.SoundWaveAssetPtr.TryLoad<USoundWave>(out var w)) loadedWave = w; } catch { }
                            }
                            if (loadedWave is not null)
                            {
                                AddSoundObject(loadedWave, role, label, startTime, looping, depth + 1);
                            }
                        }
                    }
                }
            }

            // UMetaSoundSource or any sound/blueprint graph: scan direct properties + package ImportMap!
            if (soundObj.Owner is not null)
            {
                var pkg = soundObj.Owner;
                for (int i = 0; i < pkg.ImportMapLength && results.Count < 12; i++)
                {
                    try
                    {
                        var resolved = pkg.ResolvePackageIndex(new FPackageIndex(pkg, -(i + 1)));
                        if (resolved is null) continue;
                        var cls = resolved.Class?.Name.Text ?? "";
                        var nm = resolved.Name.Text ?? "";
                        bool looksLikeSound =
                            cls.Equals("SoundWave", StringComparison.OrdinalIgnoreCase)
                            || cls.Equals("SoundCue", StringComparison.OrdinalIgnoreCase)
                            || cls.Equals("MetaSoundSource", StringComparison.OrdinalIgnoreCase)
                            || nm.Contains("Music", StringComparison.OrdinalIgnoreCase)
                            || nm.Contains("Emote_", StringComparison.OrdinalIgnoreCase)
                            || nm.Contains("Audio", StringComparison.OrdinalIgnoreCase)
                            || nm.Contains("Sound", StringComparison.OrdinalIgnoreCase);

                        if (!looksLikeSound) continue;
                        if (resolved.TryLoad(out var loaded) && loaded is not null)
                        {
                            if (loaded is USoundWave or USoundCue or UMetaUSoundSource)
                            {
                                AddSoundObject(loaded, role, label, startTime, looping, depth + 1);
                            }
                        }
                    }
                    catch { }
                }
            }

            // Also walk all soft/hard sound properties on this object
            ScanPropertiesForSounds(soundObj.Properties, role, label, startTime, looping, depth + 1);
        }

        void ScanPropertiesForSounds(
            IReadOnlyList<FPropertyTag>? props,
            string role,
            string label,
            float startTime,
            bool looping,
            int depth)
        {
            if (props is null || depth > 5 || results.Count >= 12) return;
            foreach (var p in props)
            {
                var propName = p.Name.Text ?? "";
                var val = p.Tag?.GenericValue;
                if (val is null) continue;
                InspectValueForSounds(val, propName, role, label, startTime, looping, depth);
            }
        }

        void InspectValueForSounds(
            object val,
            string propName,
            string role,
            string label,
            float startTime,
            bool looping,
            int depth)
        {
            if (depth > 5 || results.Count >= 12) return;
            if (val is FSoftObjectPath soft && !string.IsNullOrWhiteSpace(soft.AssetPathName.Text))
            {
                var pathText = soft.AssetPathName.Text;
                if (propName.Contains("Sound", StringComparison.OrdinalIgnoreCase)
                    || propName.Contains("Music", StringComparison.OrdinalIgnoreCase)
                    || propName.Contains("Audio", StringComparison.OrdinalIgnoreCase)
                    || pathText.Contains("/Sounds/", StringComparison.OrdinalIgnoreCase)
                    || pathText.Contains("/Audio/", StringComparison.OrdinalIgnoreCase)
                    || pathText.Contains("/Music", StringComparison.OrdinalIgnoreCase))
                {
                    try
                    {
                        if (soft.TryLoad(out var loaded) && loaded is not null)
                        {
                            if (loaded is USoundBase or USoundWave or USoundCue or UMetaUSoundSource
                                || loaded.ExportType.Contains("Sound", StringComparison.OrdinalIgnoreCase))
                            {
                                var (r, l) = RefineSoundRole(propName, role, label);
                                AddSoundObject(loaded, r, l, startTime, looping, depth + 1);
                            }
                        }
                    }
                    catch { }
                }
            }
            else if (val is FPackageIndex pkgIdx && !pkgIdx.IsNull)
            {
                if (propName.Contains("Sound", StringComparison.OrdinalIgnoreCase)
                    || propName.Contains("Music", StringComparison.OrdinalIgnoreCase)
                    || propName.Contains("Audio", StringComparison.OrdinalIgnoreCase))
                {
                    try
                    {
                        if (pkgIdx.TryLoad(out var loaded) && loaded is not null)
                        {
                            if (loaded is USoundBase or USoundWave or USoundCue or UMetaUSoundSource
                                || loaded.ExportType.Contains("Sound", StringComparison.OrdinalIgnoreCase))
                            {
                                var (r, l) = RefineSoundRole(propName, role, label);
                                AddSoundObject(loaded, r, l, startTime, looping, depth + 1);
                            }
                        }
                    }
                    catch { }
                }
            }
            else if (val is FInstancedStruct inst && inst.NonConstStruct is FStructFallback instFb)
            {
                ScanPropertiesForSounds(instFb.Properties, role, label, startTime, looping, depth + 1);
            }
            else if (val is FInstancedStruct[] instArr)
            {
                foreach (var item in instArr)
                {
                    if (item.NonConstStruct is FStructFallback itemFb)
                        ScanPropertiesForSounds(itemFb.Properties, role, label, startTime, looping, depth + 1);
                }
            }
            else if (val is FStructFallback fb)
            {
                ScanPropertiesForSounds(fb.Properties, role, label, startTime, looping, depth + 1);
            }
            else if (val is FScriptStruct st && st.StructType is FStructFallback stFb)
            {
                ScanPropertiesForSounds(stFb.Properties, role, label, startTime, looping, depth + 1);
            }
            else if (val is UScriptArray arr)
            {
                foreach (var elem in arr.Properties)
                {
                    if (elem.GenericValue is not null)
                        InspectValueForSounds(elem.GenericValue, propName, role, label, startTime, looping, depth + 1);
                }
            }
            else if (val is UScriptMap map)
            {
                foreach (var kv in map.Properties)
                {
                    if (kv.Value?.GenericValue is not null)
                        InspectValueForSounds(kv.Value.GenericValue, propName, role, label, startTime, looping, depth + 1);
                }
            }
        }

        static (string Role, string Label) RefineSoundRole(string propName, string defaultRole, string defaultLabel)
        {
            if (propName.Contains("Swing", StringComparison.OrdinalIgnoreCase)
                || propName.Contains("PrimaryFire", StringComparison.OrdinalIgnoreCase))
                return ("swing", "Golpe / Swing");
            if (propName.Contains("Equip", StringComparison.OrdinalIgnoreCase))
                return ("equip", "Sonido al equipar");
            if (propName.Contains("Impact", StringComparison.OrdinalIgnoreCase))
                return ("impact", "Impacto");
            if (propName.Contains("Open", StringComparison.OrdinalIgnoreCase))
                return ("open", "Despliegue");
            if (propName.Contains("Close", StringComparison.OrdinalIgnoreCase))
                return ("close", "Cierre");
            if (propName.Contains("Thrust", StringComparison.OrdinalIgnoreCase))
                return ("loop", "Planeo");
            return (defaultRole, defaultLabel);
        }

        var exportType = rootObj.ExportType;

        // 1. Music Pack -> FrontEndLobbyMusic (plus UE5 DataList scan)
        if (exportType.Contains("MusicPack", StringComparison.OrdinalIgnoreCase))
        {
            foreach (var prop in new[] { "FrontEndLobbyMusic", "LobbyMusic", "Music", "FrontEndLobbyMusicAsset" })
            {
                if (TryLoadReferencedObject<UObject>(rootObj, prop, out var musicObj) && musicObj is not null)
                {
                    AddSoundObject(musicObj, "music", "Música del lobby", 0f, true);
                }
            }
            if (results.Count == 0)
            {
                ScanPropertiesForSounds(rootObj.Properties, "music", "Música del lobby", 0f, true, 0);
            }
        }

        // 2. Emote / Toy -> inspect Animation Montages & their Sound Notifies
        if (exportType.Contains("DanceItemDefinition", StringComparison.OrdinalIgnoreCase)
            || exportType.Contains("ToyItemDefinition", StringComparison.OrdinalIgnoreCase))
        {
            var montages = ResolveEmoteAnimations(rootObj);
            foreach (var anim in montages)
            {
                if (anim.TryGetValue(out FStructFallback[] notifies, "Notifies") && notifies is not null)
                {
                    foreach (var notify in notifies)
                    {
                        float startTime = ExtractNotifyStartTime(notify);
                        UObject? target = null;
                        if (notify.TryGetValue(out FPackageIndex stateRef, "NotifyStateClass") && !stateRef.IsNull)
                            stateRef.TryLoad(out target);
                        else if (notify.TryGetValue(out FPackageIndex notifyRef, "Notify") && !notifyRef.IsNull)
                            notifyRef.TryLoad(out target);

                        if (target is null) continue;
                        var nType = target.ExportType;
                        if (!nType.Contains("Sound", StringComparison.OrdinalIgnoreCase)
                            && !nType.Contains("Audio", StringComparison.OrdinalIgnoreCase)
                            && !nType.Contains("Music", StringComparison.OrdinalIgnoreCase)
                            && !nType.Contains("Foley", StringComparison.OrdinalIgnoreCase))
                        {
                            continue;
                        }

                        // Prefer 1P / main emote sound over 3P duplicate
                        bool foundDirect = false;
                        foreach (var sp in new[] { "EmoteSound1P", "Sound", "SoundToPlay", "Sound1P", "EmoteSound3P", "Sound3P" })
                        {
                            if (TryLoadReferencedObject<UObject>(target, sp, out var sObj) && sObj is not null)
                            {
                                string role = sp.Contains("Emote", StringComparison.OrdinalIgnoreCase) ? "emote_music" : "emote_sfx";
                                string lbl = role == "emote_music" ? "Audio del baile" : "Efecto de sonido";
                                AddSoundObject(sObj, role, lbl, startTime, role == "emote_music");
                                foundDirect = true;
                                if (sp == "EmoteSound1P") break; // don't duplicate 1P + 3P
                            }
                        }
                        if (!foundDirect)
                        {
                            ScanPropertiesForSounds(target.Properties, "emote_sfx", "Audio del baile", startTime, false, 0);
                        }
                    }
                }
                if (results.Count > 0) break; // stop after primary montage yields real audio
            }

            // Also scan emote definition itself
            if (results.Count == 0)
            {
                ScanPropertiesForSounds(rootObj.Properties, "emote_music", "Audio del baile", 0f, true, 0);
            }
        }

        // 3. Pickaxe -> WeaponDefinition (Swing, Equip, Impact sounds + UE5.4 DataList + WeaponActorClass + Default Pickaxe fallback)
        if (exportType.Contains("Pickaxe", StringComparison.OrdinalIgnoreCase))
        {
            if (TryLoadReferencedObject<UObject>(rootObj, "WeaponDefinition", out var wepDef) && wepDef is not null)
            {
                foreach (var (prop, role, lbl) in new[]
                {
                    ("SwingSound", "swing", "Golpe / Swing"),
                    ("PrimaryFireSound", "swing", "Golpe principal"),
                    ("EquipSound", "equip", "Sonido al equipar"),
                    ("GenericImpactSound", "impact", "Impacto")
                })
                {
                    if (TryLoadReferencedObject<UObject>(wepDef, prop, out var sObj) && sObj is not null)
                        AddSoundObject(sObj, role, lbl, 0f, false);
                }
                ScanPropertiesForSounds(wepDef.Properties, "sfx", "Efecto de pico", 0f, false, 0);

                // Inspect custom WeaponActorClass blueprint CDO for swing/equip sound overrides
                if (TryLoadReferencedObject<UObject>(wepDef, "WeaponActorClass", out var wepActorClass)
                    && wepActorClass?.Owner is not null)
                {
                    foreach (var exp in wepActorClass.Owner.GetExports())
                    {
                        if (exp.Name.StartsWith("Default__", StringComparison.OrdinalIgnoreCase))
                        {
                            ScanPropertiesForSounds(exp.Properties, "swing", "Golpe / Swing", 0f, false, 0);
                        }
                    }
                }
            }

            // Pickaxes that inherit default Fortnite harvesting tool sounds without custom overrides:
            // pull genuine Fortnite default pickaxe swing/equip/impact audio from WID_Harvest_Pickaxe_Athena_C_T01!
            if (results.Count == 0)
            {
                const string defaultHarvestPath = "FortniteGame/Content/Athena/Items/Weapons/WID_Harvest_Pickaxe_Athena_C_T01";
                UObject? defaultHarvest = null;
                if (provider.TryLoadPackageObject(defaultHarvestPath, out var dhObj) && dhObj is not null)
                {
                    defaultHarvest = dhObj;
                }
                else
                {
                    var key = provider.Files.Keys.FirstOrDefault(k =>
                        k.EndsWith("WID_Harvest_Pickaxe_Athena_C_T01.uasset", StringComparison.OrdinalIgnoreCase));
                    if (key is not null && provider.TryLoadPackageObject(key.Replace('\\', '/')[..^7], out var dynDh))
                        defaultHarvest = dynDh;
                }

                if (defaultHarvest is not null)
                {
                    foreach (var (prop, role, lbl) in new[]
                    {
                        ("SwingSound", "swing", "Golpe / Swing"),
                        ("PrimaryFireSound", "swing", "Golpe principal"),
                        ("EquipSound", "equip", "Sonido al equipar"),
                        ("GenericImpactSound", "impact", "Impacto")
                    })
                    {
                        if (TryLoadReferencedObject<UObject>(defaultHarvest, prop, out var sObj) && sObj is not null)
                            AddSoundObject(sObj, role, lbl, 0f, false);
                    }
                    ScanPropertiesForSounds(defaultHarvest.Properties, "sfx", "Sonido de pico", 0f, false, 0);
                }
            }
        }

        // 4. Glider -> OpenSound, CloseSound, ThrustLoopSound + DataList + ParachutePrefabClass
        if (exportType.Contains("Glider", StringComparison.OrdinalIgnoreCase))
        {
            foreach (var (prop, role, lbl, loop) in new[]
            {
                ("OpenSound", "open", "Despliegue", false),
                ("ThrustLoopSound", "loop", "Planeo", true),
                ("CloseSound", "close", "Cierre", false),
                ("OpenSound3P", "open", "Despliegue", false)
            })
            {
                if (TryLoadReferencedObject<UObject>(rootObj, prop, out var sObj) && sObj is not null)
                    AddSoundObject(sObj, role, lbl, 0f, loop);
            }
            if (results.Count == 0)
            {
                ScanPropertiesForSounds(rootObj.Properties, "open", "Despliegue", 0f, false, 0);
            }
            if (results.Count == 0
                && TryLoadReferencedObject<UObject>(rootObj, "ParachutePrefabClass", out var gliderBp)
                && gliderBp?.Owner is not null)
            {
                foreach (var exp in gliderBp.Owner.GetExports())
                {
                    if (exp.Name.StartsWith("Default__", StringComparison.OrdinalIgnoreCase))
                        ScanPropertiesForSounds(exp.Properties, "open", "Despliegue", 0f, false, 0);
                }
            }
        }

        // 4b. Pet Carriers (AthenaPetCarrierItemDefinition) -> DefaultPet -> PetSoundBank & CosmeticSoundLibraries
        if (TryLoadReferencedObject<UObject>(rootObj, "DefaultPet", out var petSoundDef) && petSoundDef is not null)
        {
            if (TryLoadReferencedObject<UObject>(petSoundDef, "PetSoundBank", out var soundBank) && soundBank is not null)
            {
                AddSoundObject(soundBank, "pet_sfx", "Sonido de mascota", 0f, false);
            }
            foreach (var libObj in LoadObjectArray(petSoundDef, "CosmeticSoundLibraries"))
            {
                AddSoundObject(libObj, "pet_sfx", "Sonido de mascota", 0f, false);
            }
            ScanPropertiesForSounds(petSoundDef.Properties, "pet_sfx", "Sonido de mascota", 0f, false, 0);
        }

        // 5. Skins / Backpacks / Contrails / Others -> BuiltInEmotes + direct sound properties
        if (results.Count == 0)
        {
            foreach (var builtIn in LoadObjectArray(rootObj, "BuiltInEmotes"))
            {
                var sub = CollectCosmeticSoundWaves(provider, builtIn);
                foreach (var s in sub)
                {
                    if (seenWavePaths.Add(s.Wave.GetPathName()))
                        results.Add(s with { Label = $"Gesto integrado: {builtIn.Name}" });
                }
            }
            ScanPropertiesForSounds(rootObj.Properties, "sfx", "Sonido del cosmético", 0f, false, 0);
        }

        // 6. Exact cosmetic stem audio lookup inside mounted paks (e.g. Emote_GeoidTusk_Music, FN_Feral_Menu_Loop)
        if (results.Count == 0)
        {
            bool isMusicPack = exportType.Contains("MusicPack", StringComparison.OrdinalIgnoreCase);
            var stem = ExtractCosmeticStem(rootObj.Name);
            if (!string.IsNullOrWhiteSpace(stem) && stem.Length >= 5)
            {
                var candidates = new List<(string Key, int Priority)>();
                foreach (var key in provider.Files.Keys)
                {
                    if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                    var norm = key.Replace('\\', '/');
                    if (!norm.Contains("/Sounds/", StringComparison.OrdinalIgnoreCase)
                        && !norm.Contains("/Audio/", StringComparison.OrdinalIgnoreCase)
                        && !norm.Contains("/Music", StringComparison.OrdinalIgnoreCase))
                        continue;

                    if (isMusicPack && norm.Contains("/Emotes/", StringComparison.OrdinalIgnoreCase))
                        continue;

                    var fileName = Path.GetFileNameWithoutExtension(norm);
                    if (!fileName.Contains(stem, StringComparison.OrdinalIgnoreCase)) continue;
                    // Avoid partial unrelated substring matches: ensure boundary around stem
                    int pos = fileName.IndexOf(stem, StringComparison.OrdinalIgnoreCase);
                    bool leftOk = pos == 0 || !char.IsLetterOrDigit(fileName[pos - 1]);
                    int endPos = pos + stem.Length;
                    bool rightOk = endPos == fileName.Length || !char.IsLetterOrDigit(fileName[endPos]);
                    if (!leftOk || !rightOk) continue;

                    int prio;
                    if (isMusicPack)
                    {
                        prio = fileName.Contains("Menu_Loop", StringComparison.OrdinalIgnoreCase)
                            || fileName.Contains("Lobby", StringComparison.OrdinalIgnoreCase)
                            || fileName.Contains("MusicPack", StringComparison.OrdinalIgnoreCase) ? 0
                            : norm.Contains("/Music/", StringComparison.OrdinalIgnoreCase) && fileName.Contains("Loop", StringComparison.OrdinalIgnoreCase) ? 1
                            : norm.Contains("/Music/", StringComparison.OrdinalIgnoreCase) ? 2
                            : fileName.Contains("Music", StringComparison.OrdinalIgnoreCase) ? 3
                            : 5;
                    }
                    else
                    {
                        prio = fileName.Contains("Music", StringComparison.OrdinalIgnoreCase) ? 0
                            : fileName.Contains("Loop", StringComparison.OrdinalIgnoreCase) ? 1
                            : fileName.Contains("Cue", StringComparison.OrdinalIgnoreCase) ? 2
                            : fileName.Contains("Open", StringComparison.OrdinalIgnoreCase) || fileName.Contains("Swing", StringComparison.OrdinalIgnoreCase) ? 3
                            : 4;
                    }
                    candidates.Add((norm, prio));
                }

                candidates.Sort((a, b) => a.Priority.CompareTo(b.Priority));
                int maxToTry = isMusicPack ? 2 : 4;
                foreach (var (norm, _) in candidates.Take(maxToTry))
                {
                    var pkgPath = norm[..^7];
                    if (provider.TryLoadPackageObject(pkgPath, out var audioObj) && audioObj is not null)
                    {
                        var role = isMusicPack ? "music" : "audio";
                        var label = isMusicPack ? "Música del lobby" : Path.GetFileNameWithoutExtension(norm);
                        AddSoundObject(audioObj, role, label, 0f, isMusicPack);
                    }
                    if (results.Count >= (isMusicPack ? 1 : 4)) break;
                }
            }
        }

        return results;
    }

    private static string ExtractCosmeticStem(string assetName)
    {
        var s = assetName.Trim();
        foreach (var prefix in new[]
        {
            "EID_", "Character_", "Backpack_", "BID_", "Pickaxe_", "Glider_",
            "MusicPack_", "TOY_", "Toy_", "Shoes_", "Trails_", "CID_"
        })
        {
            if (s.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                s = s[prefix.Length..];
                break;
            }
        }
        // Strip legacy numbered prefixes like "347_Athena_Commando_M_Name" or "231_Feral"
        var parts = s.Split('_', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length >= 4 && int.TryParse(parts[0], out _))
        {
            return parts[^1];
        }
        if (parts.Length >= 2 && int.TryParse(parts[0], out _))
        {
            return string.Join("_", parts[1..]);
        }
        return s;
    }

    private static bool TryConvertRawAudioToWav(string inputPath, string formatExt, string outputWavPath)
    {
        var baseDir = AppContext.BaseDirectory;
        var toolsDirs = new[]
        {
            Path.Combine(baseDir, "native"),
            baseDir,
            Path.Combine(GetAppDataRoot(), "tools")
        };

        string? FindTool(string exeName)
        {
            foreach (var d in toolsDirs)
            {
                var p = Path.Combine(d, exeName);
                if (File.Exists(p)) return p;
            }
            return null;
        }

        bool RunProc(string exe, string args)
        {
            try
            {
                var psi = new System.Diagnostics.ProcessStartInfo
                {
                    FileName = exe,
                    Arguments = args,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using var proc = System.Diagnostics.Process.Start(psi);
                if (proc is null) return false;
                proc.WaitForExit(15000);
                return proc.ExitCode == 0 && File.Exists(outputWavPath) && new FileInfo(outputWavPath).Length > 44;
            }
            catch
            {
                return false;
            }
        }

        if (formatExt == "rada")
        {
            var radadec = FindTool("radadec.exe");
            if (radadec is not null)
            {
                if (RunProc(radadec, $"-i \"{inputPath}\" -o \"{outputWavPath}\"")) return true;
                if (RunProc(radadec, $"\"{inputPath}\" \"{outputWavPath}\"")) return true;
            }
        }
        if (formatExt == "binka")
        {
            var binkadec = FindTool("binkadec.exe");
            if (binkadec is not null)
            {
                if (RunProc(binkadec, $"--input \"{inputPath}\" --output \"{outputWavPath}\"")) return true;
                if (RunProc(binkadec, $"-i \"{inputPath}\" -o \"{outputWavPath}\"")) return true;
            }
        }
        var vgm = FindTool("vgmstream-cli.exe");
        if (vgm is not null)
        {
            if (RunProc(vgm, $"-o \"{outputWavPath}\" \"{inputPath}\"")) return true;
        }
        if (formatExt is "opus" or "adpcm")
        {
            if (RunProc("ffmpeg", $"-y -i \"{inputPath}\" \"{outputWavPath}\"")) return true;
        }
        return false;
    }

    // =========================================================================
    // 3D Fortnite Item Wrap Preview Exporter
    // Applies the genuine Fortnite ItemWrapMaterial (M_FN_Customization_MASTER)
    // onto genuine Fortnite 3D Weapon / Vehicle meshes from mounted paks.
    // =========================================================================

    private static string ResolveWrapTarget(List<string>? variantTags)
    {
        if (variantTags is not null)
        {
            foreach (var raw in variantTags)
            {
                var lower = (raw ?? "").Trim().ToLowerInvariant();
                if (lower.Contains("shotgun")) return "shotgun";
                if (lower.Contains("pistol")) return "pistol";
                if (lower.Contains("vehicle") || lower.Contains("car")) return "vehicle";
                if (lower.Contains("rifle") || lower.Contains("ar")) return "rifle";
            }
        }
        return "rifle";
    }

    private static USkeletalMesh? LoadWrapPreviewMesh(DefaultFileProvider provider, string target)
    {
        var candidates = target switch
        {
            "shotgun" => new[]
            {
                "FortniteGame/Content/Weapons/FORT_Shotguns/Mesh/SK_Pump_Shotgun_Mark_II_Base",
                "FortniteGame/Content/Weapons/FORT_Shotguns/Mesh/SK_Tactical_Shotgun_Mark_II_Base",
                "FortniteGame/Content/Weapons/FORT_Shotguns/Mesh/SK_Longarm_Enforcer_Athena",
                "FortniteGame/Content/Weapons/FORT_Shotguns/Mesh/SK_Shotgun_Drum"
            },
            "pistol" => new[]
            {
                "FortniteGame/Content/Weapons/FORT_Pistols/Mesh/SK_Pistol_Auto",
                "FortniteGame/Content/Weapons/FORT_Pistols/Mesh/SK_Pistol_HandCannon_BR",
                "FortniteGame/Content/Weapons/FORT_Pistols/Mesh/SK_ModernRevolver",
                "FortniteGame/Content/Weapons/FORT_Pistols/Mesh/SK_Pistol_RetroSciFi"
            },
            "vehicle" => new[]
            {
                "FortniteGame/Plugins/GameFeatures/VehicleCosmetics/Content/Bodies/Pumpernickel/Meshes/SK_Vehicle_Pumpernickel"
            },
            _ => new[]
            {
                "FortniteGame/Content/Weapons/FORT_Rifles/Mesh/SK_Assault_Rifle_Mark_II_Base",
                "FortniteGame/Content/Weapons/FORT_Rifles/Mesh/SK_MachineGun_01",
                "FortniteGame/Content/Weapons/FORT_Rifles/Mesh/SK_Noble_Rifle",
                "FortniteGame/Content/Weapons/FORT_Rifles/Mesh/SK_Hydraulic_Drum_Assault"
            }
        };

        foreach (var path in candidates)
        {
            var obj = LoadRequestedObject(provider, path);
            if (obj is USkeletalMesh skel) return skel;
        }

        // Dynamic fallback scan across mounted paks so future Fortnite updates keep working automatically
        var folderNeedle = target switch
        {
            "shotgun" => "/FORT_Shotguns/Mesh/SK_",
            "pistol" => "/FORT_Pistols/Mesh/SK_",
            "vehicle" => "/VehicleCosmetics/Content/Bodies/",
            _ => "/FORT_Rifles/Mesh/SK_"
        };

        foreach (var key in provider.Files.Keys)
        {
            var norm = key.Replace('\\', '/');
            if (!norm.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
            if (!norm.Contains(folderNeedle, StringComparison.OrdinalIgnoreCase)) continue;
            if (target == "vehicle" && !norm.Contains("/Meshes/SK_", StringComparison.OrdinalIgnoreCase)) continue;
            if (norm.Contains("Skeleton", StringComparison.OrdinalIgnoreCase)
                || norm.Contains("Physics", StringComparison.OrdinalIgnoreCase)
                || norm.Contains("AnimBP", StringComparison.OrdinalIgnoreCase)
                || norm.Contains("HitBox", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }
            var obj = LoadRequestedObject(provider, norm[..^7]);
            if (obj is USkeletalMesh skel) return skel;
        }

        return null;
    }

    private static bool IsWrapPlaceholderTextureName(string? texName)
    {
        if (string.IsNullOrWhiteSpace(texName)) return true;
        var n = texName.Trim().ToLowerInvariant();
        return n.Contains("uvcheaker")
            || n.Contains("uvchecker")
            || n.Contains("defaultdiffuse")
            || n.Contains("defaultnormal")
            || n.Contains("defaulttexture")
            || n.Contains("t_blackmask")
            || n.Contains("t_whitemask")
            || n.Contains("t_blacksrgb")
            || n.Contains("flatnormal")
            || n.Contains("vertgradient")
            || n.Contains("whitesquare")
            || n.Contains("blacksquare")
            || n == "t_default_d"
            || n == "t_default_n";
    }

    private static bool ShouldKeepOriginalSlotOnWrapTarget(string target, string? slotName)
    {
        if (string.IsNullOrWhiteSpace(slotName)) return false;
        var s = slotName.ToLowerInvariant();
        if (s.Contains("glass") || s.Contains("lens") || s.Contains("optic") || s.Contains("scope_glass"))
            return true;
        if (target == "vehicle")
        {
            return s.Contains("window")
                || s.Contains("windshield")
                || s.Contains("wheel")
                || s.Contains("tire")
                || s.Contains("tyre")
                || s.Contains("rim")
                || s.Contains("interior")
                || s.Contains("headlight")
                || s.Contains("taillight")
                || s.Contains("brake")
                || s.Contains("undercarriage")
                || s.Contains("chassis_dark");
        }
        return false;
    }

    private static MaterialBuilder BuildWrapPbrMaterial(
        UMaterialInterface wrapMat,
        string fallbackName,
        ExportOptions options,
        ExportSession session,
        GltfMaterialFormat materialFormat)
    {
        var texParams = new Dictionary<string, UTexture2D>(StringComparer.OrdinalIgnoreCase);
        var vecParams = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
        var scalarParams = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);

        // Walk MaterialInstanceConstant chain (child overrides parent)
        var chain = new List<UMaterialInstanceConstant>();
        UMaterialInterface? cursor = wrapMat;
        int depth = 0;
        while (cursor is UMaterialInstanceConstant mic && depth < 5)
        {
            chain.Add(mic);
            depth++;
            try
            {
                cursor = mic.Parent?.Load<UMaterialInterface>();
            }
            catch
            {
                cursor = null;
            }
        }
        chain.Reverse(); // Parent first, child overrides last

        foreach (var mic in chain)
        {
            foreach (var tp in mic.TextureParameterValues)
            {
                try
                {
                    if (!string.IsNullOrWhiteSpace(tp.Name)
                        && tp.ParameterValue is not null
                        && tp.ParameterValue.TryLoad<UTexture2D>(out var tex)
                        && tex is not null)
                    {
                        texParams[tp.Name] = tex;
                    }
                }
                catch { }
            }
            foreach (var vp in mic.VectorParameterValues)
            {
                if (!string.IsNullOrWhiteSpace(vp.Name) && vp.ParameterValue.HasValue)
                {
                    vecParams[vp.Name] = vp.ParameterValue.Value;
                }
            }
            foreach (var sp in mic.ScalarParameterValues)
            {
                if (!string.IsNullOrWhiteSpace(sp.Name))
                {
                    scalarParams[sp.Name] = sp.ParameterValue;
                }
            }
        }

        // Start with CUE4Parse standard resolution, then layer Fortnite Wrap Master Shader parameters
        var builder = new MaterialBuilder(wrapMat.Name ?? fallbackName)
            .WithBaseColor(Vector4.One)
            .WithMetallicRoughness(0.35f, 0.38f);

        bool appliedDiffuseTex = false;

        // 1. Pick best authentic diffuse/pattern texture (skipping dummy UVCheaker / DefaultDiffuse / masks)
        var diffusePriority = new[]
        {
            "Triplaner_01_Diffuse",
            "Wrap_Diffuse",
            "Eff_Galaxy__Tex_Gal",
            "SideProejction 01 Diffuse",
            "TS_BaseColor_01",
            "TS_BaseColor_02",
            "AnimatedDif_Texture01",
            "Diffuse",
            "BaseColor",
            "Albedo",
            "Pattern"
        };

        UTexture2D? chosenDiffuse = null;
        foreach (var key in diffusePriority)
        {
            if (texParams.TryGetValue(key, out var t) && !IsWrapPlaceholderTextureName(t.Name))
            {
                chosenDiffuse = t;
                break;
            }
        }
        if (chosenDiffuse is null)
        {
            // Fallback: any non-placeholder texture whose param or asset name looks like diffuse/wrap art
            foreach (var kv in texParams)
            {
                var pk = kv.Key.ToLowerInvariant();
                var tn = kv.Value.Name.ToLowerInvariant();
                if (IsWrapPlaceholderTextureName(kv.Value.Name)) continue;
                if (pk.Contains("normal") || pk.Contains("mask") || pk.Contains("msk") || tn.EndsWith("_n") || tn.EndsWith("_m") || tn.EndsWith("_msk"))
                    continue;
                if (pk.Contains("diffuse") || pk.Contains("basecolor") || pk.Contains("albedo") || pk.Contains("gal") || pk.Contains("tex") || tn.Contains("wrap"))
                {
                    chosenDiffuse = kv.Value;
                    break;
                }
            }
        }

        if (chosenDiffuse is not null)
        {
            try
            {
                var png = MaterialTextureConverter.Encode(new FMaterialTexture(chosenDiffuse), options);
                if (png is { Length: > 0 })
                {
                    ImageBuilder img = png;
                    img.Name = chosenDiffuse.Name;
                    builder.WithChannelImage(KnownChannel.BaseColor, img);
                    appliedDiffuseTex = true;
                }
            }
            catch { }
        }

        // 2. If no diffuse texture was found via Wrap Master params, try standard CUE4Parse material resolver
        if (!appliedDiffuseTex)
        {
            try
            {
                var resolvedPbr = session.ResolveMaterial(wrapMat, options.MaterialDepth);
                materialFormat.Apply(resolvedPbr, builder);
                if (builder.GetChannel(KnownChannel.BaseColor)?.Texture is not null)
                    appliedDiffuseTex = true;
            }
            catch { }
        }

        // 3. Base color tint for solid-color / anodized wraps when no pattern texture is present
        if (!appliedDiffuseTex)
        {
            FLinearColor? bestColor = null;
            foreach (var key in new[] { "Simple_Color", "Triplaner_01_DiffuseSimpleColor", "BaseColor", "DiffuseColor", "PrimaryColor", "Tint" })
            {
                if (vecParams.TryGetValue(key, out var c))
                {
                    bestColor = c;
                    break;
                }
            }
            if (bestColor is { } col)
            {
                // Convert linear UE color to vivid sRGB-friendly glTF baseColor factor
                var clamped = new Vector4(
                    Math.Clamp(col.R, 0.02f, 1.0f),
                    Math.Clamp(col.G, 0.02f, 1.0f),
                    Math.Clamp(col.B, 0.02f, 1.0f),
                    1.0f
                );
                builder.WithBaseColor(clamped);
            }
        }

        // 4. Normal map (skip FlatNormalBlue / DefaultDiffuse)
        UTexture2D? chosenNormal = null;
        foreach (var key in new[] { "Triplaner_01_Normals", "Wrap_Normals", "TS_Normal_01", "Normal", "NormalMap" })
        {
            if (texParams.TryGetValue(key, out var nTex) && !IsWrapPlaceholderTextureName(nTex.Name))
            {
                chosenNormal = nTex;
                break;
            }
        }
        if (chosenNormal is not null)
        {
            try
            {
                var png = MaterialTextureConverter.Encode(new FMaterialTexture(chosenNormal), options);
                if (png is { Length: > 0 })
                {
                    ImageBuilder img = png;
                    img.Name = chosenNormal.Name;
                    builder.WithChannelImage(KnownChannel.Normal, img);
                }
            }
            catch { }
        }

        // 5. Metallic & Roughness from Wrap Master parameters
        float metallic = 0.35f;
        foreach (var key in new[] { "Triplaner_Metalness", "Simple_Metalness", "Metallic", "Metalness" })
        {
            if (scalarParams.TryGetValue(key, out var m))
            {
                metallic = Math.Clamp(m, 0.0f, 0.96f);
                break;
            }
        }
        float roughness = 0.38f;
        foreach (var key in new[] { "Triplaner_RoughnessMin", "Simple_Roughness", "Eff_Galaxy_Rougness", "Roughness" })
        {
            if (scalarParams.TryGetValue(key, out var r))
            {
                roughness = Math.Clamp(r, 0.12f, 0.92f);
                break;
            }
        }
        builder.WithMetallicRoughness(metallic, roughness);

        // 6. Emissive accents (galaxy / neon / animated wraps)
        bool hasGalaxy = texParams.ContainsKey("Eff_Galaxy__Tex_Gal")
            && !IsWrapPlaceholderTextureName(texParams["Eff_Galaxy__Tex_Gal"].Name);
        if (hasGalaxy && chosenDiffuse is not null)
        {
            try
            {
                var png = MaterialTextureConverter.Encode(new FMaterialTexture(chosenDiffuse), options);
                if (png is { Length: > 0 })
                {
                    ImageBuilder emImg = png;
                    emImg.Name = $"{chosenDiffuse.Name}_emissive";
                    builder.WithChannelImage(KnownChannel.Emissive, emImg);
                    builder.WithEmissive(new Vector3(0.85f, 0.85f, 0.85f), 0.75f);
                }
            }
            catch { }
        }
        else
        {
            foreach (var key in new[] { "EmissiveColor", "Emissive_Color", "TopS Emissive_01_Color-", "TS_Emissive01_Color", "Panning Emissive Color" })
            {
                if (vecParams.TryGetValue(key, out var ec))
                {
                    var rgb = new Vector3(Math.Max(0f, ec.R), Math.Max(0f, ec.G), Math.Max(0f, ec.B));
                    float maxComp = MathF.Max(rgb.X, MathF.Max(rgb.Y, rgb.Z));
                    if (maxComp > 0.35f)
                    {
                        var norm = rgb / MathF.Max(1.0f, maxComp);
                        builder.WithEmissive(norm, 0.35f);
                        break;
                    }
                }
            }
        }

        return builder;
    }

    private static string? ExportItemWrapToGlb(
        DefaultFileProvider provider,
        UObject wrapObj,
        string safeName,
        List<string>? variantTags,
        string outputGlbPath)
    {
        var target = ResolveWrapTarget(variantTags);
        var previewMesh = LoadWrapPreviewMesh(provider, target);
        if (previewMesh is null)
        {
            return $"no Fortnite preview mesh found in mounted paks for wrap target '{target}'";
        }

        UMaterialInterface? wrapMat = null;
        TryLoadReferencedObject(wrapObj, "ItemWrapMaterial", out wrapMat);
        if (wrapMat is null && wrapObj.TryGetValue(out FInstancedStruct[] dataList, "DataList") && dataList is not null)
        {
            foreach (var inst in dataList)
            {
                if (inst.NonConstStruct is FStructFallback fb
                    && fb.TryGetValue(out FSoftObjectPath softMat, "ItemWrapMaterial")
                    && !string.IsNullOrWhiteSpace(softMat.AssetPathName.Text))
                {
                    try
                    {
                        if (softMat.TryLoad<UMaterialInterface>(out var loaded) && loaded is not null)
                        {
                            wrapMat = loaded;
                            break;
                        }
                    }
                    catch { }
                }
            }
        }

        if (wrapMat is null)
        {
            return $"wrap '{wrapObj.Name}' does not expose a loadable ItemWrapMaterial";
        }

        var options = new ExportOptions(
            meshFormat: EMeshFormat.Gltf2,
            meshQuality: EMeshQuality.Highest,
            textureFormat: ETextureFormat.Png,
            exportMaterials: true,
            exportMorphTargets: false
        );

        var session = new ExportSession(options);
        var materialFormat = new GltfMaterialFormat(options, session);
        var materialCache = new Dictionary<string, MaterialBuilder>(StringComparer.OrdinalIgnoreCase);
        var wrapBuilder = BuildWrapPbrMaterial(wrapMat, $"{safeName}_WrapMat", options, session, materialFormat);

        using var dto = new SkeletalMeshDto(previewMesh, options);
        if (dto.LODs.Count == 0)
        {
            return $"wrap preview mesh '{previewMesh.Name}' has 0 LODs";
        }

        var lod = dto.LODs[0];
        var sceneBuilder = new SceneBuilder($"{safeName}_{target}");
        var meshBuilder = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>($"{previewMesh.Name}_{target}");

        FColor[]? colors = lod.VertexColors is { Length: > 0 } ? lod.VertexColors[0].Colors : null;
        var uvCount = 1 + lod.ExtraUvs.Length;
        var uvList1 = new Vector2[uvCount];
        var uvList2 = new Vector2[uvCount];
        var uvList3 = new Vector2[uvCount];

        int wrappedSlots = 0;
        for (int i = 0; i < lod.Sections.Length; i++)
        {
            var section = lod.Sections[i];
            var slot = lod.Owner.GetMaterial(section);

            MaterialBuilder mat;
            bool keepOriginal = ShouldKeepOriginalSlotOnWrapTarget(target, slot?.Name)
                && (lod.Sections.Length > 1);
            if (keepOriginal)
            {
                mat = BuildPbrMaterial(
                    null,
                    slot,
                    $"KeepSlot_{i}",
                    null,
                    options,
                    session,
                    materialFormat,
                    materialCache
                );
            }
            else
            {
                mat = wrapBuilder;
                wrappedSlots++;
            }

            var prim = meshBuilder.UsePrimitive(mat);
            for (int j = 0; j < section.NumFaces; j++)
            {
                var idx0 = lod.Indices[section.FirstIndex + j * 3 + 0];
                var idx1 = lod.Indices[section.FirstIndex + j * 3 + 1];
                var idx2 = lod.Indices[section.FirstIndex + j * 3 + 2];

                var vert1 = lod.Vertices[idx0];
                var vert2 = lod.Vertices[idx1];
                var vert3 = lod.Vertices[idx2];

                var v1 = ToGltfVertex(vert1);
                var v2 = ToGltfVertex(vert2);
                var v3 = ToGltfVertex(vert3);

                uvList1[0] = (Vector2)vert1.Uv;
                uvList2[0] = (Vector2)vert2.Uv;
                uvList3[0] = (Vector2)vert3.Uv;
                for (int k = 0; k < lod.ExtraUvs.Length; k++)
                {
                    uvList1[k + 1] = (Vector2)lod.ExtraUvs[k][idx0];
                    uvList2[k + 1] = (Vector2)lod.ExtraUvs[k][idx1];
                    uvList3[k + 1] = (Vector2)lod.ExtraUvs[k][idx2];
                }

                var c1 = new VertexColorXTextureX(uvList1, colors?[idx0], options.ExportMaterials);
                var c2 = new VertexColorXTextureX(uvList2, colors?[idx1], options.ExportMaterials);
                var c3 = new VertexColorXTextureX(uvList3, colors?[idx2], options.ExportMaterials);

                prim.AddTriangle(
                    new VertexBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>(v1, c1),
                    new VertexBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>(v2, c2),
                    new VertexBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>(v3, c3)
                );
            }
        }

        // Export as clean rigid display mesh so the weapon/vehicle orbits smoothly in 3D without dummy armature overhead
        sceneBuilder.AddRigidMesh(meshBuilder, Matrix4x4.Identity);
        var model = sceneBuilder.ToGltf2();
        model.SaveGLB(outputGlbPath);
        return null;
    }

    private static int HandleInspectAsset(BridgeRequest req)
    {
        using var provider = OpenProvider(req, loadMappings: true, enableOnDemand: true);
        provider.LoadVirtualPaths();

        var matches = new Dictionary<string, List<string>>();
        if (!string.IsNullOrWhiteSpace(req.ProbeFile))
        {
            foreach (var needle in req.ProbeFile.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                var found = provider.Files.Keys
                    .Where(k => k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)
                        && k.Contains(needle, StringComparison.OrdinalIgnoreCase))
                    .Take(20)
                    .ToList();
                matches[needle] = found;
            }
        }

        object? assetInfo = null;
        if (!string.IsNullOrWhiteSpace(req.AssetPath))
        {
            var obj = LoadRequestedObject(provider, req.AssetPath);
            if (obj is not null)
            {
                var props = obj.Properties.Select(p => $"{p.Name.Text}={p.Tag?.GenericValue}").ToList();
                object? matInfo = null;
                if (TryLoadReferencedObject<UMaterialInterface>(obj, "ItemWrapMaterial", out var wrapMat) && wrapMat is not null)
                {
                    var texParams = new List<string>();
                    var vecParams = new List<string>();
                    var scalarParams = new List<string>();
                    if (wrapMat is UMaterialInstanceConstant mic)
                    {
                        foreach (var tp in mic.TextureParameterValues)
                            texParams.Add($"{tp.Name}={tp.ParameterValue?.Name}");
                        foreach (var vp in mic.VectorParameterValues)
                            vecParams.Add($"{vp.Name}=({vp.ParameterValue?.R:F2},{vp.ParameterValue?.G:F2},{vp.ParameterValue?.B:F2},{vp.ParameterValue?.A:F2})");
                        foreach (var sp in mic.ScalarParameterValues)
                            scalarParams.Add($"{sp.Name}={sp.ParameterValue:F2}");
                    }
                    matInfo = new
                    {
                        name = wrapMat.Name,
                        type = wrapMat.ExportType,
                        path = wrapMat.GetPathName(),
                        parent = (wrapMat as UMaterialInstance)?.Parent?.Name,
                        texParams,
                        vecParams,
                        scalarParams
                    };
                }
                assetInfo = new
                {
                    name = obj.Name,
                    type = obj.ExportType,
                    props,
                    itemWrapMaterial = matInfo
                };
            }
        }

        WriteJson(new { ok = true, asset = assetInfo, matches });
        return 0;
    }

    public static string NormalizeAssetObjectPath(string raw)
    {
        var trimmed = raw.Trim();
        var dotIdx = trimmed.IndexOf('.');
        return dotIdx > 0 ? trimmed[..dotIdx] : trimmed;
    }

    private static bool IsBlockedEmoteAnimBoneName(string boneName)
    {
        if (string.IsNullOrWhiteSpace(boneName)) return false;
        var lower = boneName.Trim().ToLowerInvariant();
        return lower.StartsWith("l_lip") || lower.StartsWith("r_lip") || lower.StartsWith("c_lip")
            || lower.StartsWith("l_brow") || lower.StartsWith("r_brow") || lower.StartsWith("c_brow")
            || lower.StartsWith("l_eye") || lower.StartsWith("r_eye") || lower.StartsWith("c_eye")
            || lower.StartsWith("l_cheek") || lower.StartsWith("r_cheek")
            || lower.StartsWith("l_lid") || lower.StartsWith("r_lid")
            || lower.StartsWith("l_nose") || lower.StartsWith("r_nose") || lower.StartsWith("c_nose")
            || lower.StartsWith("l_mouth") || lower.StartsWith("r_mouth") || lower.StartsWith("c_mouth")
            || lower.StartsWith("c_jaw") || lower.StartsWith("jaw")
            || lower.StartsWith("tongue") || lower.StartsWith("teeth")
            || lower.StartsWith("face") || lower.StartsWith("fac_") || lower.StartsWith("facial_")
            || lower.Contains("_lip_") || lower.Contains("_brow_") || lower.Contains("_eyelid")
            || lower.Contains("eyelash") || lower.Contains("pupil") || lower.Contains("cornea");
    }

    private static string SanitizeFileName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var chars = name.Select(c => invalid.Contains(c) ? '_' : c).ToArray();
        return new string(chars).Trim('_');
    }
}
