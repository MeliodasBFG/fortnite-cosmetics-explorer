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
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;
using SixLabors.ImageSharp.Processing;

namespace Cue4ParseBridge;

using VERTEX = VertexPositionNormalTangent;

public sealed record DynamicKeyDto(
    [property: JsonPropertyName("pakFilename")] string? PakFilename,
    [property: JsonPropertyName("pakGuid")] string PakGuid,
    [property: JsonPropertyName("key")] string Key
);

public sealed record IconExportItemDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("assetPath")] string AssetPath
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
    [property: JsonPropertyName("variantTags")] List<string>? VariantTags,
    [property: JsonPropertyName("iconItems")] List<IconExportItemDto>? IconItems = null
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
    [property: JsonPropertyName("hasMeshAsset")] bool HasMeshAsset,
    [property: JsonPropertyName("iconPath")] string? IconPath = null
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
                "export-icons" => HandleExportIcons(req),
                "inspect-asset" => HandleInspectAsset(req),
                "audit-companions" => HandleAuditCompanions(req),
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

        // Deterministic VFS precedence using explicit high readOrder values:
        // FileProviderDictionary.TryGetValue iterates _indicesBag ordered by readOrder DESCENDING,
        // so calling AddFiles with default readOrder=0 was overridden by pakchunk100iad-WindowsClient.utoc!
        // Always give *_OnDemand.utoc (real optional/HD assets) higher readOrder than local IAD stubs,
        // and give *_P patch containers the highest readOrder.
        long onDemandOrder = 1_000_000_000L;
        foreach (var vfs in provider.MountedVfs.OrderBy(v => v.Name, StringComparer.OrdinalIgnoreCase))
        {
            if (vfs.Name.EndsWith("_OnDemand.utoc", StringComparison.OrdinalIgnoreCase)
                && !vfs.Name.Contains("_P", StringComparison.OrdinalIgnoreCase)
                && vfs.Files.Count > 0)
            {
                provider.Files.AddFiles(vfs.Files, ++onDemandOrder);
            }
        }
        long patchOrder = 2_000_000_000L;
        foreach (var vfs in provider.MountedVfs.OrderBy(v => v.Name, StringComparer.OrdinalIgnoreCase))
        {
            if ((vfs.Name.EndsWith("_P.utoc", StringComparison.OrdinalIgnoreCase)
                 || vfs.Name.EndsWith("_P.pak", StringComparison.OrdinalIgnoreCase))
                && vfs.Files.Count > 0)
            {
                provider.Files.AddFiles(vfs.Files, ++patchOrder);
            }
        }
        long patchOnDemandOrder = 3_000_000_000L;
        foreach (var vfs in provider.MountedVfs.OrderBy(v => v.Name, StringComparer.OrdinalIgnoreCase))
        {
            if (vfs.Name.EndsWith("_OnDemand.utoc", StringComparison.OrdinalIgnoreCase)
                && vfs.Name.Contains("_P", StringComparison.OrdinalIgnoreCase)
                && vfs.Files.Count > 0)
            {
                provider.Files.AddFiles(vfs.Files, ++patchOnDemandOrder);
            }
        }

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
        var iconsCacheDir = Path.Combine(GetAppDataRoot(), "cache", "icons");
        var iconExportOpts = new ExportOptions(textureFormat: ETextureFormat.Png);
        bool virtualPathsLoaded = false;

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
            string? displayName = null;
            string? description = null;
            string rarityValue = "common";
            string? iconPath = null;

            // Sidekicks / Companions (CosmeticCompanions plugin) are not yet listed by Fortnite-API BR,
            // so read their native game ItemName, ItemDescription, Rarity, and 2D Icon directly from paks!
            if (typeValue == "sidekick")
            {
                try
                {
                    if (!virtualPathsLoaded)
                    {
                        provider.LoadVirtualPaths();
                        virtualPathsLoaded = true;
                    }
                    if (provider.TryLoadPackage(objectPath, out var compPkg))
                    {
                        var compObj = PickPrimaryExport(compPkg, id);
                        if (compObj is not null)
                        {
                            displayName = ReadTextProperty(compObj, "ItemName");
                            description = ReadTextProperty(compObj, "ItemDescription");
                            rarityValue = ReadCosmeticRarity(compObj) ?? "epic";
                            iconPath = TryExtractCosmeticIconPng(provider, compObj, id, iconsCacheDir, iconExportOpts, iconVfsIndex: null);
                        }
                    }
                }
                catch { }
            }

            items.Add(new CosmeticAssetDto(
                Id: id,
                AssetPath: objectPath,
                ClassName: className,
                DisplayName: displayName,
                Description: description,
                TypeValue: typeValue,
                RarityValue: rarityValue,
                SeriesBackend: null,
                SetBackend: null,
                MeshAssetPath: modelable ? objectPath : null,
                HasMeshAsset: modelable,
                IconPath: iconPath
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

    private static string? ReadCosmeticRarity(UObject obj)
    {
        foreach (var p in obj.Properties)
        {
            if (p.Name.Text.Equals("Rarity", StringComparison.OrdinalIgnoreCase))
            {
                var raw = p.Tag?.GenericValue?.ToString() ?? "";
                var idx = raw.LastIndexOf("::", StringComparison.Ordinal);
                var val = (idx >= 0 ? raw[(idx + 2)..] : raw).Trim().ToLowerInvariant();
                if (!string.IsNullOrEmpty(val)) return val;
            }
        }
        return null;
    }

    private static List<string> BuildUiIconVfsIndex(DefaultFileProvider provider)
    {
        var list = new List<string>(8192);
        foreach (var key in provider.Files.Keys)
        {
            if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
            var norm = key.Replace('\\', '/');
            if (norm.Contains("/UI/Foundation/Textures/Icons/", StringComparison.OrdinalIgnoreCase)
                || norm.Contains("/2dAssets/Loadingscreens/", StringComparison.OrdinalIgnoreCase)
                || norm.Contains("/Textures/BattleRoyale/FeaturedItems/", StringComparison.OrdinalIgnoreCase)
                || norm.Contains("/Cosmetics/Icons/", StringComparison.OrdinalIgnoreCase)
                || norm.Contains("/UI/Icons/", StringComparison.OrdinalIgnoreCase))
            {
                list.Add(norm);
            }
        }
        return list;
    }

    private static UTexture? TryLoadTextureFromAny(DefaultFileProvider provider, object? val)
    {
        if (val is null) return null;
        if (val is UTexture directTex) return directTex;
        if (val is FSoftObjectPath sp && !string.IsNullOrWhiteSpace(sp.AssetPathName.Text))
        {
            try
            {
                if (sp.TryLoad<UTexture>(out var t1) && t1 is not null) return t1;
            }
            catch { }
            try
            {
                var path = sp.AssetPathName.Text;
                if (provider.TryLoadPackageObject<UTexture>(path, out var t2) && t2 is not null) return t2;
                var dotIdx = path.LastIndexOf('.');
                if (dotIdx > 0)
                {
                    var pkgPath = path[..dotIdx];
                    if (provider.TryLoadPackage(pkgPath, out var pkg))
                    {
                        var found = pkg.GetExports().OfType<UTexture>().FirstOrDefault();
                        if (found is not null) return found;
                    }
                }
            }
            catch { }
            try
            {
                if (sp.TryLoad<UMaterialInstanceConstant>(out var mic) && mic is not null)
                {
                    return ExtractIconTextureFromMaterial(mic);
                }
            }
            catch { }
        }
        if (val is FPackageIndex pi && !pi.IsNull)
        {
            try
            {
                if (pi.TryLoad<UTexture>(out var t1) && t1 is not null) return t1;
                if (pi.TryLoad<UMaterialInstanceConstant>(out var mic) && mic is not null)
                {
                    return ExtractIconTextureFromMaterial(mic);
                }
            }
            catch { }
        }
        return null;
    }

    private static UTexture? ExtractIconTextureFromMaterial(UMaterialInstanceConstant mic)
    {
        try
        {
            foreach (var tp in mic.TextureParameterValues)
            {
                if (tp.ParameterValue is not null && tp.ParameterValue.TryLoad<UTexture>(out var tex) && tex is not null)
                {
                    return tex;
                }
            }
        }
        catch { }
        return null;
    }

    private static UTexture? TryFindIconTextureInStruct(DefaultFileProvider provider, FStructFallback fb, int depth = 0)
    {
        if (depth > 2) return null;
        string[] iconPropNames =
        {
            "LargeIcon", "Icon", "SmallIcon", "BackgroundImage", "SpriteSheet",
            "LargePreviewImage", "SmallPreviewImage", "FeaturedImage", "PreviewImage",
            "ResourceObject", "Texture"
        };
        foreach (var prop in iconPropNames)
        {
            if (fb.TryGetValue(out FSoftObjectPath sp, prop))
            {
                var t = TryLoadTextureFromAny(provider, sp);
                if (t is not null) return t;
            }
            if (fb.TryGetValue(out FPackageIndex pi, prop))
            {
                var t = TryLoadTextureFromAny(provider, pi);
                if (t is not null) return t;
            }
        }
        foreach (var p in fb.Properties)
        {
            var raw = p.Tag?.GenericValue;
            if (raw is FStructFallback nested)
            {
                var t = TryFindIconTextureInStruct(provider, nested, depth + 1);
                if (t is not null) return t;
            }
            else if (raw is FInstancedStruct inst && inst.NonConstStruct is FStructFallback instFb)
            {
                var t = TryFindIconTextureInStruct(provider, instFb, depth + 1);
                if (t is not null) return t;
            }
        }
        return null;
    }

    private static UTexture? TryFindIconTextureOnObject(DefaultFileProvider provider, UObject obj)
    {
        if (obj is UTexture selfTex) return selfTex;
        string[] directProps =
        {
            "LargePreviewImage", "SmallPreviewImage", "BackgroundImage", "SpriteSheet",
            "LargeIcon", "Icon", "SmallIcon", "FeaturedImage", "PreviewImage"
        };
        foreach (var prop in directProps)
        {
            if (TryLoadReferencedObject<UTexture>(obj, prop, out var t) && t is not null)
                return t;
            if (obj.TryGetValue(out FSoftObjectPath sp, prop))
            {
                var loaded = TryLoadTextureFromAny(provider, sp);
                if (loaded is not null) return loaded;
            }
        }

        // DataList can be FInstancedStruct[] or FStructFallback[] depending on UE version/usmap
        if (obj.TryGetValue(out FInstancedStruct[] dataListInst, "DataList") && dataListInst is not null)
        {
            foreach (var inst in dataListInst)
            {
                if (inst.NonConstStruct is FStructFallback fb)
                {
                    var t = TryFindIconTextureInStruct(provider, fb);
                    if (t is not null) return t;
                }
            }
        }
        if (obj.TryGetValue(out FStructFallback[] dataListFb, "DataList") && dataListFb is not null)
        {
            foreach (var fb in dataListFb)
            {
                var t = TryFindIconTextureInStruct(provider, fb);
                if (t is not null) return t;
            }
        }
        // Fallback: inspect raw DataList property array elements
        foreach (var p in obj.Properties)
        {
            if (!p.Name.Text.Equals("DataList", StringComparison.OrdinalIgnoreCase)) continue;
            if (p.Tag?.GenericValue is UScriptArray arr)
            {
                foreach (var elem in arr.Properties)
                {
                    var gv = elem.GenericValue;
                    if (gv is FInstancedStruct inst && inst.NonConstStruct is FStructFallback fb1)
                    {
                        var t = TryFindIconTextureInStruct(provider, fb1);
                        if (t is not null) return t;
                    }
                    else if (gv is FStructFallback fb2)
                    {
                        var t = TryFindIconTextureInStruct(provider, fb2);
                        if (t is not null) return t;
                    }
                }
            }
        }
        return null;
    }

    private static UTexture? TryFindIconTextureByVfsFallback(
        DefaultFileProvider provider,
        string id,
        string? exportType,
        List<string>? iconVfsIndex)
    {
        if (iconVfsIndex is null || iconVfsIndex.Count == 0 || string.IsNullOrWhiteSpace(id))
            return null;

        // Strip common cosmetic ID prefixes to obtain the core stem (e.g. Character_FawnBell -> FawnBell)
        var stem = id;
        foreach (var prefix in new[]
        {
            "Character_", "Pickaxe_", "Glider_", "Contrail_", "LoadingScreen_",
            "Shoes_", "Backpack_", "Emoji_", "Spray_", "EID_", "BID_", "CID_", "LSID_", "Wrap_"
        })
        {
            if (stem.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && stem.Length > prefix.Length + 2)
            {
                stem = stem[prefix.Length..];
                break;
            }
        }

        // Determine preferred folder/filename hints by cosmetic type
        var et = exportType ?? "";
        string[] preferredHints = et switch
        {
            var s when s.Contains("Character", StringComparison.OrdinalIgnoreCase) => new[] { "/Soldier/", "T_Soldier_", "T_AthenaSoldiers_" },
            var s when s.Contains("Pickaxe", StringComparison.OrdinalIgnoreCase) => new[] { "/Weapons/", "T_Icon_Pickaxes_", "T-Icon-Pickaxes-" },
            var s when s.Contains("Glider", StringComparison.OrdinalIgnoreCase) => new[] { "/Skydiving/", "T_Icon_Glider_", "T-Icon-Glider-" },
            var s when s.Contains("Contrail", StringComparison.OrdinalIgnoreCase) => new[] { "/FX-Trails/", "T_IconTrails_", "Contrail_" },
            var s when s.Contains("LoadingScreen", StringComparison.OrdinalIgnoreCase) => new[] { "/Loadingscreens/", "T_LS_", "LoadingScreen_" },
            var s when s.Contains("Shoes", StringComparison.OrdinalIgnoreCase) => new[] { "/Shoes/", "T_UI_Icon_Shoes_" },
            var s when s.Contains("Backpack", StringComparison.OrdinalIgnoreCase) => new[] { "/Backpacks/", "T_Icon_Backpacks_", "T-Icon-Backpacks-" },
            var s when s.Contains("Emoji", StringComparison.OrdinalIgnoreCase) => new[] { "/Emoji/", "T-Item-Emoji-", "T_UI_Emoji_" },
            var s when s.Contains("Dance", StringComparison.OrdinalIgnoreCase) => new[] { "/Emotes/", "T_UI_Icon_Emote_", "T-Icon-Emotes-" },
            _ => Array.Empty<string>()
        };

        string? bestPath = null;
        int bestScore = int.MinValue;
        var idLower = id.ToLowerInvariant();
        var stemLower = stem.ToLowerInvariant();

        foreach (var path in iconVfsIndex)
        {
            var fn = Path.GetFileNameWithoutExtension(path);
            var fnLower = fn.ToLowerInvariant();
            bool matchesId = fnLower.Contains(idLower, StringComparison.Ordinal);
            bool matchesStem = stemLower.Length >= 4 && fnLower.Contains(stemLower, StringComparison.Ordinal);
            if (!matchesId && !matchesStem) continue;

            // Avoid matching beanstalk/lego/maskoff/alt variants when standard exists
            int score = matchesId ? 100 : 50;
            if (preferredHints.Length > 0)
            {
                bool hintHit = false;
                foreach (var h in preferredHints)
                {
                    if (path.Contains(h, StringComparison.OrdinalIgnoreCase))
                    {
                        score += 80;
                        hintHit = true;
                        break;
                    }
                }
                if (!hintHit) score -= 40;
            }
            if (fnLower.EndsWith("_l", StringComparison.Ordinal)) score += 25;
            if (fnLower.Contains("pbr", StringComparison.Ordinal)) score -= 5;
            if (path.Contains("/Beanstalk", StringComparison.OrdinalIgnoreCase)) score -= 120;
            if (fnLower.Contains("_maskoff", StringComparison.Ordinal) || fnLower.Contains("_alt", StringComparison.Ordinal)) score -= 15;

            if (score > bestScore)
            {
                bestScore = score;
                bestPath = path;
            }
        }

        if (bestPath is null || bestScore < 40) return null;
        try
        {
            var pkgPath = bestPath.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)
                ? bestPath[..^7]
                : bestPath;
            if (provider.TryLoadPackage(pkgPath, out var pkg))
            {
                return pkg.GetExports().OfType<UTexture>().FirstOrDefault();
            }
        }
        catch { }
        return null;
    }

    private static string? TryExtractCosmeticIconPng(
        DefaultFileProvider provider,
        UObject obj,
        string id,
        string iconsCacheDir,
        ExportOptions opts,
        List<string>? iconVfsIndex)
    {
        try
        {
            var outPng = Path.Combine(iconsCacheDir, $"{SanitizeFileName(id)}_160.png");
            if (File.Exists(outPng) && new FileInfo(outPng).Length > 128)
            {
                return "data:image/png;base64," + Convert.ToBase64String(File.ReadAllBytes(outPng));
            }

            UTexture? iconTex = TryFindIconTextureOnObject(provider, obj);

            // Pickaxes frequently store their icon/DataList on their referenced WeaponDefinition
            if (iconTex is null && TryLoadReferencedObject<UObject>(obj, "WeaponDefinition", out var wepDef) && wepDef is not null)
            {
                iconTex = TryFindIconTextureOnObject(provider, wepDef);
            }

            // VFS icon index fallback for UE5.5+ cosmetics whose icon texture lives under /UI/Foundation/Textures/Icons/
            if (iconTex is null)
            {
                iconTex = TryFindIconTextureByVfsFallback(provider, id, obj.ExportType, iconVfsIndex);
            }

            if (iconTex is null) return null;

            var png = MaterialTextureConverter.Encode(new FMaterialTexture(iconTex), opts);
            if (png is { Length: > 128 })
            {
                using var img = SixLabors.ImageSharp.Image.Load<Rgba32>(png);
                if (img.Width > 160 || img.Height > 160)
                {
                    img.Mutate(x => x.Resize(new ResizeOptions
                    {
                        Size = new Size(160, 160),
                        Mode = ResizeMode.Max
                    }));
                }
                using var ms = new MemoryStream();
                img.SaveAsPng(ms);
                var compactBytes = ms.ToArray();
                Directory.CreateDirectory(iconsCacheDir);
                File.WriteAllBytes(outPng, compactBytes);
                return "data:image/png;base64," + Convert.ToBase64String(compactBytes);
            }
        }
        catch { }
        return null;
    }

    private static int HandleExportIcons(BridgeRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.PaksDir) || !Directory.Exists(req.PaksDir))
            return Fail($"paksDir does not exist: {req.PaksDir}");
        if (req.IconItems is null || req.IconItems.Count == 0)
        {
            WriteJson(new { ok = true, icons = new Dictionary<string, string>() });
            return 0;
        }

        using var provider = OpenProvider(req, loadMappings: true, enableOnDemand: true);
        provider.LoadVirtualPaths();
        var iconVfsIndex = BuildUiIconVfsIndex(provider);

        var iconsDir = !string.IsNullOrWhiteSpace(req.OutputDir)
            ? req.OutputDir
            : Path.Combine(Path.GetTempPath(), "fce_icons");
        Directory.CreateDirectory(iconsDir);
        var texOpts = new ExportOptions();
        var icons = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        foreach (var item in req.IconItems)
        {
            if (string.IsNullOrWhiteSpace(item.Id) || string.IsNullOrWhiteSpace(item.AssetPath))
                continue;
            try
            {
                var rootObj = LoadRequestedObject(provider, item.AssetPath);
                if (rootObj is null) continue;
                var dataUrl = TryExtractCosmeticIconPng(provider, rootObj, item.Id, iconsDir, texOpts, iconVfsIndex);
                if (!string.IsNullOrWhiteSpace(dataUrl))
                {
                    icons[item.Id] = dataUrl;
                }
            }
            catch { }
        }

        WriteJson(new { ok = true, icons });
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

        if (lower.Contains("/spritedefinitions/"))
        {
            var fileName = Path.GetFileNameWithoutExtension(lower);
            if (fileName.StartsWith("esd_") || fileName.StartsWith("eid_burntpeanut"))
            {
                typeValue = "sprite";
                className = "ExtractableItemDefinition";
                return true;
            }
            return false;
        }

        if (lower.Contains("/cosmeticcompanions/content/assets/items/")
            && !lower.Contains("/junocosmeticcompanions/")
            && !lower.Contains("/reactfx/")
            && !lower.Contains("/questassets/")
            && !lower.Contains("/cosmeticvarianttokens/"))
        {
            var fileName = Path.GetFileNameWithoutExtension(lower);
            if (fileName.StartsWith("companion_"))
            {
                typeValue = "sidekick";
                className = "CosmeticCompanionItemDefinition";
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
        var lowerNormPath = normalizedPath.ToLowerInvariant();
        if (lowerNormPath.Contains("/filterconfigs/")
            || lowerId.EndsWith("_filterset")
            || lowerId.Contains("_random") || lowerId.EndsWith("random")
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
        return typeValue is "outfit" or "backpack" or "pickaxe" or "glider" or "shoe" or "toy" or "emote" or "wrap" or "sidekick";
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
            // For Toys (AthenaToyItemDefinition), also extract the thrown 3D object (Basketball, Golfball,
            // BeachBall, Frisbee, WaterBalloon, Bottle, etc.) from ToyActorClass so the throw animation
            // renders the genuine 3D toy prop in the character's hand!
            List<ResolvedMeshPart>? extraToyProps = null;
            if (rootObj.ExportType.Contains("ToyItemDefinition", StringComparison.OrdinalIgnoreCase))
            {
                var toyParts = new List<ResolvedMeshPart>();
                var toySeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var toySelfOverrides = ExtractMaterialOverrides(rootObj);
                foreach (var bpProp in new[] { "ToyActorClass", "ActorClass" })
                {
                    if (TryLoadReferencedObject<UObject>(rootObj, bpProp, out var toyBp) && toyBp is not null)
                    {
                        ExtractMeshesFromBlueprint(toyBp, toyParts, toySeen);
                        if (toyParts.Count > 0) break;
                    }
                }
                if (toyParts.Count > 0 && toySelfOverrides.Count > 0)
                {
                    for (int ti = 0; ti < toyParts.Count; ti++)
                    {
                        var merged = new Dictionary<int, UMaterialInterface>(toyParts[ti].MaterialOverrides);
                        foreach (var kv in toySelfOverrides) merged[kv.Key] = kv.Value;
                        toyParts[ti] = toyParts[ti] with { MaterialOverrides = merged };
                    }
                }
                if (toyParts.Count > 0) extraToyProps = toyParts;
            }

            var candidates = ResolveEmoteAnimations(rootObj);
            if (candidates.Count > 0)
            {
                var baseEmotePoseAsset = ResolveDefaultBaseHeadPoseAsset(provider, isFemale: false);
                string? lastErr = null;
                foreach (var animAsset in candidates)
                {
                    var animErr = ExportEmoteAnimationWithPropsAndVfx(animAsset, safeName, outGlbPath, extraToyProps, baseEmotePoseAsset);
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
        bool isSprite = rootObj.ExportType.Contains("ExtractableItemDefinition", StringComparison.OrdinalIgnoreCase)
            || req.AssetPath.Contains("/SpriteDefinitions/", StringComparison.OrdinalIgnoreCase);
        if (isSprite && parts.Count == 0)
        {
            CollectSpriteMeshParts(provider, rootObj, req.AssetPath, parts);
        }
        if (parts.Count == 0)
        {
            WriteJson(new
            {
                ok = false,
                error = $"no exportable skeletal or static mesh found for '{rootObj.Name}' ({rootObj.ExportType})"
            });
            return Task.FromResult(0);
        }

        // 2b. Resolve genuine Fortnite Lobby Idle animation + UPoseAsset facial rig + Companion Emotes/Extras:
        // - Outfits: FrontendAnimMontageIdleOverride -> DefaultMontageLookupTable -> official Male/Female BR idle
        //            + Head UPoseAsset + DefaultFaceIdle_Frontend_Add facial idle + embedded skinFacePoses for Studio emotes!
        // - Companions/Sidekicks: AnimTableAsset -> LobbyIdle + CAS_*_Emote -> CompanionEmote + Interact/React/Action clips
        //                         + Companion UPoseAsset + Emote VFX/Props + dilating pupil_size eye shader curves!
        // - Spirits (Sprites): genuine Sprite Creature idle/celebrate animation from Sprites_*/SpriteLibrary_*!
        UAnimationAsset? lobbyIdleAnim = null;
        if (isSprite)
        {
            lobbyIdleAnim = ResolveSpriteIdleAnimation(provider, rootObj, req.AssetPath);
        }
        UAnimationAsset? companionBasePoseAnim = null;
        UAnimationAsset? companionTailAnim = null;
        UAnimationAsset? companionEmoteAnim = null;
        PoseAssetData? resolvedPoseAsset = null;
        UAnimationAsset? facialIdleAnim = null;
        List<(string ClipName, UAnimationAsset Anim)>? companionExtraAnims = null;
        bool isCompanion = rootObj.ExportType.Contains("CompanionItemDefinition", StringComparison.OrdinalIgnoreCase);
        bool isCharacter = rootObj.ExportType.Contains("CharacterItemDefinition", StringComparison.OrdinalIgnoreCase);
        bool isGlider = rootObj.ExportType.Contains("Glider", StringComparison.OrdinalIgnoreCase);
        JsonObject? gliderEffectsJson = null;
        if (isCharacter)
        {
            lobbyIdleAnim = ResolveSkinLobbyIdleAnimation(provider, rootObj);
            resolvedPoseAsset = ResolveSkinHeadPoseAsset(provider, rootObj, parts);
            facialIdleAnim = ResolveSkinFacialIdleSequence(provider, rootObj, parts);
        }
        else if (isCompanion)
        {
            lobbyIdleAnim = ResolveCompanionIdleAnimation(provider, rootObj, out companionBasePoseAnim, out companionTailAnim);
            companionEmoteAnim = ResolveCompanionEmoteAnimation(provider, rootObj, req.VariantTags);
            resolvedPoseAsset = ResolveCompanionPoseAsset(provider, rootObj, parts);
            facialIdleAnim = ResolveDefaultFacialIdleAsset(provider);
            companionExtraAnims = ResolveCompanionExtraAnimations(provider, rootObj, lobbyIdleAnim, companionEmoteAnim);
        }
        else if (isGlider)
        {
            var (gDeploy, gIdle, gClose) = ResolveGliderAnimations(provider, rootObj, parts);
            lobbyIdleAnim = gIdle;
            var gExtras = new List<(string ClipName, UAnimationAsset Anim)>();
            if (gDeploy is not null) gExtras.Add(("GliderDeploy", gDeploy));
            if (gClose is not null) gExtras.Add(("GliderClose", gClose));
            if (gExtras.Count > 0) companionExtraAnims = gExtras;
            gliderEffectsJson = ExtractGliderEffectsMetadata(provider, rootObj, parts);
        }

        var meshErr = ExportMergedMeshPartsToGlb(
            provider,
            rootObj,
            safeName,
            parts,
            variantState,
            outGlbPath,
            lobbyIdleAnim,
            isCompanion || isGlider || isSprite,
            companionBasePoseAnim,
            companionTailAnim,
            companionEmoteAnim,
            resolvedPoseAsset,
            facialIdleAnim,
            companionExtraAnims,
            gliderEffectsJson);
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
                    || norm.Contains("/CosmeticShoes/Content/Assets/Items/Cosmetics/", StringComparison.OrdinalIgnoreCase)
                    || norm.Contains("/CosmeticCompanions/Content/Assets/Items/", StringComparison.OrdinalIgnoreCase))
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

        // 8. Apply requested ItemVariants (and channel defaults for Companions/Sidekicks whose
        // default outfit/accessory visibility lives in ItemVariants bIsDefault=true options)
        bool isCompanionDef = obj.ExportType.Contains("CompanionItemDefinition", StringComparison.OrdinalIgnoreCase);
        if ((requestedVariantTags is { Count: > 0 }) || isCompanionDef)
        {
            ApplyItemVariants(obj, requestedVariantTags ?? [], parts, variantState, applyChannelDefaults: isCompanionDef);
        }

        parts.Sort((a, b) => a.SortOrder.CompareTo(b.SortOrder));
        return parts;
    }

    private static void ApplyItemVariants(
        UObject cosmeticObj,
        List<string> requestedTags,
        List<ResolvedMeshPart> parts,
        VariantApplicationState variantState,
        bool applyChannelDefaults = false)
    {
        var reqSet = new HashSet<string>(
            requestedTags
                .Where(t => !string.IsNullOrWhiteSpace(t))
                .Select(t => t.Trim()),
            StringComparer.OrdinalIgnoreCase
        );
        if (reqSet.Count == 0 && !applyChannelDefaults) return;

        foreach (var varObj in LoadObjectArray(cosmeticObj, "ItemVariants"))
        {
            var channelTag = ReadGameplayTag(varObj, "VariantChannelTag");
            var channelShort = ShortTagSuffix(channelTag) ?? "";

            // Handle UE5 FortCosmeticMaterialParameterSetVariant (used by customizable Sidekicks like
            // Jack-O'-Cat / Calabagato, Slurp Puppy, cats & dogs to supply default Base/Accent colors)
            if (applyChannelDefaults
                && varObj.ExportType.Contains("MaterialParameterSetVariant", StringComparison.OrdinalIgnoreCase)
                && varObj.TryGetValue(out FStructFallback mpsInline, "InlineVariant")
                && mpsInline is not null)
            {
                var defTag = ShortTagSuffix(ReadGameplayTagFromStruct(mpsInline, "DefaultActiveVariantTag")) ?? "Mat0";
                UObject? choicesAsset = null;
                if (mpsInline.TryGetValue(out FPackageIndex cPkg, "MaterialParameterSetChoices") && !cPkg.IsNull)
                    try { cPkg.TryLoad(out choicesAsset); } catch { }
                else if (mpsInline.TryGetValue(out FSoftObjectPath cSoft, "MaterialParameterSetChoices") && !string.IsNullOrWhiteSpace(cSoft.AssetPathName.Text))
                    try { cSoft.TryLoad(out choicesAsset); } catch { }

                if (choicesAsset is not null
                    && choicesAsset.TryGetValue(out FStructFallback[] choices, "Choices")
                    && choices is { Length: > 0 }
                    && mpsInline.TryGetValue(out FSoftObjectPath[] targets, "MaterialsToAlter")
                    && targets is { Length: > 0 })
                {
                    FStructFallback? chosen = null;
                    foreach (var ch in choices)
                    {
                        var cTag = ShortTagSuffix(ReadGameplayTagFromStruct(ch, "CustomizationVariantTag"));
                        if (!string.IsNullOrWhiteSpace(cTag) && cTag.Equals(defTag, StringComparison.OrdinalIgnoreCase))
                        {
                            chosen = ch;
                            break;
                        }
                    }
                    chosen ??= choices[0];

                    if (chosen.TryGetValue(out FStructFallback matParams, "MaterialParamsToApply") && matParams is not null)
                    {
                        MergeMaterialParamStructIntoTargets(matParams, targets, variantState);
                    }
                }
                continue;
            }

            // Handle UE5 FortCosmeticRichColorVariant (DefaultStartingColor + ColorParamName -> MaterialsToAlter)
            if (applyChannelDefaults
                && varObj.ExportType.Contains("RichColorVariant", StringComparison.OrdinalIgnoreCase)
                && varObj.TryGetValue(out FStructFallback rcInline, "InlineVariant")
                && rcInline is not null
                && rcInline.TryGetValue(out FStructFallback rcVar, "RichColorVar")
                && rcVar is not null)
            {
                if (rcVar.TryGetValue(out FLinearColor defCol, "DefaultStartingColor")
                    && rcVar.TryGetValue(out FName colParamName, "ColorParamName")
                    && rcVar.TryGetValue(out FSoftObjectPath[] targets, "MaterialsToAlter")
                    && targets is { Length: > 0 })
                {
                    var v4 = new Vector4(
                        Math.Clamp(defCol.R, 0f, 4f),
                        Math.Clamp(defCol.G, 0f, 4f),
                        Math.Clamp(defCol.B, 0f, 4f),
                        Math.Clamp(defCol.A, 0f, 1f)
                    );
                    foreach (var targetSoft in targets)
                    {
                        if (string.IsNullOrWhiteSpace(targetSoft.AssetPathName.Text)) continue;
                        var tNorm = NormalizeAssetObjectPath(targetSoft.AssetPathName.Text);
                        var tStem = Path.GetFileNameWithoutExtension(tNorm);
                        variantState.GetOrCreatePatch(tNorm, byPath: true).ColorParams[colParamName.Text] = v4;
                        if (!string.IsNullOrWhiteSpace(tStem))
                            variantState.GetOrCreatePatch(tStem, byPath: false).ColorParams[colParamName.Text] = v4;
                    }
                }
                continue;
            }

            var optionArrays = new List<FStructFallback[]>();
            foreach (var optProp in new[]
            {
                "PartOptions",
                "MaterialOptions",
                "MeshOptions",
                "DynamicOptions",
                "GenericTagOptions",
                "ParticleOptions",
                "PropertyOptions"
            })
            {
                if (varObj.TryGetValue(out FStructFallback[] optArr, optProp) && optArr is not null && optArr.Length > 0)
                    optionArrays.Add(optArr);
            }

            if (optionArrays.Count == 0) continue;

            // Check whether caller explicitly requested an option in this channel;
            // if not and applyChannelDefaults is enabled, fall back to the channel's bIsDefault=true option(s).
            bool channelHasExplicitMatch = false;
            if (reqSet.Count > 0)
            {
                foreach (var optArr in optionArrays)
                {
                    if (optArr.Any(opt => VariantOptionMatches(opt, channelShort, reqSet)))
                    {
                        channelHasExplicitMatch = true;
                        break;
                    }
                }
            }

            foreach (var optArr in optionArrays)
            {
                foreach (var opt in optArr)
                {
                    bool shouldApply = channelHasExplicitMatch
                        ? VariantOptionMatches(opt, channelShort, reqSet)
                        : (applyChannelDefaults && opt.TryGetValue(out bool isDef, "bIsDefault") && isDef);
                    if (!shouldApply)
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

    private static void MergeMaterialParamStructIntoTargets(
        FStructFallback block,
        FSoftObjectPath[] targets,
        VariantApplicationState variantState)
    {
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

        if (colors.Count == 0 && textures.Count == 0 && floats.Count == 0) return;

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
            || lower.Contains("emptybody")
            || lower.EndsWith("_invis")
            || lower.Contains("_invis_");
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
    /// Inspects a BlueprintGeneratedClass package (such as ToyActorClass, PetPrefabClass, ActorProp, or Glider BP)
    /// and walks its SuperStruct inheritance chain to extract SkeletalMesh / StaticMesh components
    /// (including UE5 SkeletalMeshAsset, SimpleConstructionScript, and InheritableComponentHandler overrides).
    /// </summary>
    private static void ExtractMeshesFromBlueprint(
        UObject bpClassOrObj,
        List<ResolvedMeshPart> parts,
        HashSet<string> seenMeshPaths)
    {
        var visitedPkgs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var meshPropNames = new[] { "SkeletalMesh", "SkeletalMeshAsset", "SkinnedAsset", "StaticMesh", "Mesh" };
        var compPropNames = new[] { "PetMesh", "MeshComponent", "SkeletalMeshComponent", "StaticMeshComponent", "BallMesh", "ToyMesh" };
        var childMaterialOverrides = new Dictionary<int, UMaterialInterface>();

        void ExtractFromComponent(UObject comp, Dictionary<int, UMaterialInterface> inheritedOverrides)
        {
            var compOverrides = new Dictionary<int, UMaterialInterface>(inheritedOverrides);
            if (comp.TryGetValue(out FPackageIndex[] ovMats, "OverrideMaterials") && ovMats is not null)
            {
                for (int i = 0; i < ovMats.Length; i++)
                {
                    if (!ovMats[i].IsNull && ovMats[i].TryLoad<UMaterialInterface>(out var m) && m is not null)
                    {
                        if (!compOverrides.ContainsKey(i)) compOverrides[i] = m;
                        if (!childMaterialOverrides.ContainsKey(i)) childMaterialOverrides[i] = m;
                    }
                }
            }

            foreach (var prop in meshPropNames)
            {
                if (TryLoadReferencedObject<USkeletalMesh>(comp, prop, out var skel)
                    && skel is not null
                    && !IsPlaceholderEmptyMesh(skel.Name)
                    && seenMeshPaths.Add(skel.GetPathName()))
                {
                    parts.Add(new ResolvedMeshPart(skel.Name, "prop", parts.Count, skel, null, new(compOverrides)));
                }
                else if (TryLoadReferencedObject<UStaticMesh>(comp, prop, out var stat)
                    && stat is not null
                    && !IsPlaceholderEmptyMesh(stat.Name)
                    && seenMeshPaths.Add(stat.GetPathName()))
                {
                    parts.Add(new ResolvedMeshPart(stat.Name, "prop", parts.Count, null, stat, new(compOverrides)));
                }
            }
        }

        UObject? current = bpClassOrObj;
        for (int depth = 0; depth < 6 && current is not null; depth++)
        {
            var pkg = current.Owner;
            if (pkg is null || !visitedPkgs.Add(pkg.Name)) break;

            int beforeCount = parts.Count;
            UStruct? nextSuper = null;

            foreach (var exp in pkg.GetExports())
            {
                if (exp is UStruct st && st.SuperStruct is not null && !st.SuperStruct.IsNull)
                {
                    try
                    {
                        if (st.SuperStruct.TryLoad<UStruct>(out var loadedSuper) && loadedSuper is not null)
                            nextSuper ??= loadedSuper;
                    }
                    catch { }
                }

                var t = exp.ExportType;
                bool isCandidate = t.Contains("MeshComponent", StringComparison.OrdinalIgnoreCase)
                    || t.Contains("Default__", StringComparison.OrdinalIgnoreCase)
                    || exp.Name.StartsWith("Default__", StringComparison.OrdinalIgnoreCase)
                    || t.Contains("SCS_Node", StringComparison.OrdinalIgnoreCase)
                    || t.Contains("InheritableComponentHandler", StringComparison.OrdinalIgnoreCase);

                if (!isCandidate) continue;

                // InheritableComponentHandler stores child-class component overrides in Records[*].ComponentTemplate
                if (t.Contains("InheritableComponentHandler", StringComparison.OrdinalIgnoreCase))
                {
                    if (exp.TryGetValue(out FStructFallback[] records, "Records") && records is not null)
                    {
                        foreach (var rec in records)
                        {
                            if (rec.TryGetValue(out FPackageIndex tplRef, "ComponentTemplate")
                                && !tplRef.IsNull
                                && tplRef.TryLoad(out var tplObj)
                                && tplObj is not null)
                            {
                                ExtractFromComponent(tplObj, childMaterialOverrides);
                            }
                        }
                    }
                    continue;
                }

                // SCS_Node -> ComponentTemplate
                if (t.Contains("SCS_Node", StringComparison.OrdinalIgnoreCase))
                {
                    if (TryLoadReferencedObject<UObject>(exp, "ComponentTemplate", out var scsTpl) && scsTpl is not null)
                    {
                        ExtractFromComponent(scsTpl, childMaterialOverrides);
                    }
                    continue;
                }

                ExtractFromComponent(exp, childMaterialOverrides);

                // Blueprint CDOs (e.g. Default__B_Pet_Chameleon_C) often reference child components like PetMesh
                foreach (var compProp in compPropNames)
                {
                    if (TryLoadReferencedObject<UObject>(exp, compProp, out var subComp) && subComp is not null)
                    {
                        ExtractFromComponent(subComp, childMaterialOverrides);
                    }
                }
            }

            // Stop walking up parent classes once we've found meshes on the most derived Blueprint!
            if (parts.Count > beforeCount) break;

            // If we didn't find a UStruct directly, also check current.Class?.SuperStruct
            if (nextSuper is null && current.Class is not null)
            {
                try
                {
                    if (current.Class.TryLoad<UStruct>(out var clsSt) && clsSt?.SuperStruct is not null && !clsSt.SuperStruct.IsNull)
                    {
                        clsSt.SuperStruct.TryLoad<UStruct>(out nextSuper);
                    }
                }
                catch { }
            }

            current = nextSuper;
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

    private sealed record PoseAssetBoneDelta(string BoneName, FVector Location, FQuat Rotation);

    private sealed class PoseAssetData
    {
        public Dictionary<string, List<PoseAssetBoneDelta>> PosesByName { get; } = new(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, Quaternion> ParentWorldRestGltfByBone { get; } = new(StringComparer.OrdinalIgnoreCase);
    }

    private static Quaternion AlignPoseDeltaToTargetParent(
        Quaternion gDQ,
        string srcPoseBoneName,
        NodeBuilder targetNode,
        PoseAssetData? poseAsset)
    {
        if (poseAsset is null || !poseAsset.ParentWorldRestGltfByBone.TryGetValue(srcPoseBoneName, out var srcParentWorld))
            return gDQ;
        var tgtParentWorld = targetNode.Parent is not null
            ? GetNodeWorldRotation(targetNode.Parent)
            : Quaternion.Identity;
        var qAlignParent = Quaternion.Normalize(Quaternion.Inverse(tgtParentWorld) * srcParentWorld);
        var qAlignParentInv = Quaternion.Inverse(qAlignParent);
        return Quaternion.Normalize(qAlignParent * gDQ * qAlignParentInv);
    }

    private static readonly Dictionary<string, string[]> PoseCurveAliases = new(StringComparer.OrdinalIgnoreCase)
    {
        ["look_left_pose"] = ["L_eye_look_left_pose", "R_eye_look_left_pose"],
        ["look_right_pose"] = ["L_eye_look_right_pose", "R_eye_look_right_pose"],
        ["look_up_pose"] = ["L_eye_look_up_pose", "R_eye_look_up_pose"],
        ["look_down_pose"] = ["L_eye_look_down_pose", "R_eye_look_down_pose"],
        ["l_brow_down_pose"] = ["L_brow_In_Dn_pose", "L_brow_Ot_Dn_pose"],
        ["r_brow_down_pose"] = ["R_brow_In_Dn_pose", "R_brow_Ot_Dn_pose"],
        ["l_brow_up_pose"] = ["L_brow_In_Up_pose", "L_brow_Ot_Up_pose"],
        ["r_brow_up_pose"] = ["R_brow_In_Up_pose", "R_brow_Ot_Up_pose"],
        ["l_squint_inner_pose"] = ["L_lower_lid_up_pose"],
        ["r_squint_inner_pose"] = ["R_lower_lid_up_pose"],
        // UE5 MetaHuman / Char2026 CTRL_expressions_* -> Fortnite UPoseAsset bridge!
        ["ctrl_expressions_eyeblinkl"] = ["L_blink_pose"],
        ["ctrl_expressions_eyeblinkr"] = ["R_blink_pose"],
        ["ctrl_expressions_eyewidenl"] = ["L_wide_pose"],
        ["ctrl_expressions_eyewidenr"] = ["R_wide_pose"],
        ["ctrl_expressions_eyesquintinnerl"] = ["L_squint_inner_pose"],
        ["ctrl_expressions_eyesquintinnerr"] = ["R_squint_inner_pose"],
        ["ctrl_expressions_eyelookleftl"] = ["look_left_pose", "L_eye_look_left_pose"],
        ["ctrl_expressions_eyelookleftr"] = ["R_eye_look_left_pose"],
        ["ctrl_expressions_eyelookrightl"] = ["look_right_pose", "L_eye_look_right_pose"],
        ["ctrl_expressions_eyelookrightr"] = ["R_eye_look_right_pose"],
        ["ctrl_expressions_eyelookupl"] = ["look_up_pose", "L_eye_look_up_pose"],
        ["ctrl_expressions_eyelookupr"] = ["R_eye_look_up_pose"],
        ["ctrl_expressions_eyelookdownl"] = ["look_down_pose", "L_eye_look_down_pose"],
        ["ctrl_expressions_eyelookdownr"] = ["R_eye_look_down_pose"],
        ["ctrl_expressions_browraiseinl"] = ["L_brow_up_pose", "L_brow_In_Up_pose"],
        ["ctrl_expressions_browraiseinr"] = ["R_brow_up_pose", "R_brow_In_Up_pose"],
        ["ctrl_expressions_browraiseouterl"] = ["L_brow_Ot_Up_pose"],
        ["ctrl_expressions_browraiseouterr"] = ["R_brow_Ot_Up_pose"],
        ["ctrl_expressions_browdownl"] = ["L_brow_down_pose", "L_brow_In_Dn_pose"],
        ["ctrl_expressions_browdownr"] = ["R_brow_down_pose", "R_brow_In_Dn_pose"],
        ["ctrl_expressions_browlaterall"] = ["L_brow_squeeze_in_pose"],
        ["ctrl_expressions_browlateralr"] = ["R_brow_squeeze_in_pose"],
        ["ctrl_expressions_mouthcornerpulll"] = ["L_smile_pose"],
        ["ctrl_expressions_mouthcornerpullr"] = ["R_smile_pose"],
        ["ctrl_expressions_mouthsharpcornerpulll"] = ["L_smile_pose"],
        ["ctrl_expressions_mouthsharpcornerpullr"] = ["R_smile_pose"],
        ["ctrl_expressions_mouthcornerdepressl"] = ["L_frown_pose"],
        ["ctrl_expressions_mouthcornerdepressr"] = ["R_frown_pose"],
        ["ctrl_expressions_jawopen"] = ["jaw_open_pose"],
        ["ctrl_expressions_jawleft"] = ["jaw_left_pose"],
        ["ctrl_expressions_jawright"] = ["jaw_right_pose"],
        ["ctrl_expressions_eyecheekraisel"] = ["L_cheek_up_pose"],
        ["ctrl_expressions_eyecheekraiser"] = ["R_cheek_up_pose"],
        ["ctrl_expressions_mouthupperlipraisel"] = ["L_upper_lip_raiser_pose"],
        ["ctrl_expressions_mouthupperlipraiser"] = ["R_upper_lip_raiser_pose"],
        ["ctrl_expressions_mouthlowerlipdepressl"] = ["L_lower_lip_down_pose"],
        ["ctrl_expressions_mouthlowerlipdepressr"] = ["R_lower_lip_down_pose"],
    };

    private static readonly Dictionary<string, string[]> SkinFacialBoneAliases = new(StringComparer.OrdinalIgnoreCase)
    {
        ["c_jaw"] = ["FACIAL_C_Jaw", "jaw"],
        ["jaw"] = ["FACIAL_C_Jaw", "C_jaw"],
        ["l_eye"] = ["FACIAL_L_Eye", "l_eyeball"],
        ["r_eye"] = ["FACIAL_R_Eye", "r_eyeball"],
        ["l_eyeball"] = ["L_eye", "FACIAL_L_Eye"],
        ["r_eyeball"] = ["R_eye", "FACIAL_R_Eye"],
        ["l_eye_lid_upper_mid"] = ["L_lid_upper_mid", "FACIAL_L_EyelidUpperA"],
        ["r_eye_lid_upper_mid"] = ["R_lid_upper_mid", "FACIAL_R_EyelidUpperA"],
        ["l_lid_upper_mid"] = ["L_eye_lid_upper_mid", "FACIAL_L_EyelidUpperA"],
        ["r_lid_upper_mid"] = ["R_eye_lid_upper_mid", "FACIAL_R_EyelidUpperA"],
        ["l_eye_lid_lower_mid"] = ["L_lid_lower_mid", "FACIAL_L_EyelidLowerA"],
        ["r_eye_lid_lower_mid"] = ["R_lid_lower_mid", "FACIAL_R_EyelidLowerA"],
        ["l_lid_lower_mid"] = ["L_eye_lid_lower_mid", "FACIAL_L_EyelidLowerA"],
        ["r_lid_lower_mid"] = ["R_eye_lid_lower_mid", "FACIAL_R_EyelidLowerA"],
        ["l_lip_corner"] = ["FACIAL_L_LipCorner"],
        ["r_lip_corner"] = ["FACIAL_R_LipCorner"],
        ["c_lip_upper_mid"] = ["FACIAL_C_MouthUpper"],
        ["c_lip_lower_mid"] = ["FACIAL_C_MouthLower", "FACIAL_C_LowerLipRotation"],
        ["l_lip_upper_outer"] = ["FACIAL_L_LipUpperOuter"],
        ["r_lip_upper_outer"] = ["FACIAL_R_LipUpperOuter"],
        ["l_lip_lower_outer"] = ["FACIAL_L_LipLowerOuter"],
        ["r_lip_lower_outer"] = ["FACIAL_R_LipLowerOuter"],
        ["l_brow_mid"] = ["FACIAL_L_ForeheadMid", "FACIAL_L_ForeheadIn"],
        ["r_brow_mid"] = ["FACIAL_R_ForeheadMid", "FACIAL_R_ForeheadIn"],
        ["l_brow_outer"] = ["FACIAL_L_ForeheadOut"],
        ["r_brow_outer"] = ["FACIAL_R_ForeheadOut"],
        ["c_brow_mid"] = ["FACIAL_C_Forehead"],
        ["l_cheek_inner"] = ["FACIAL_L_CheekInner"],
        ["r_cheek_inner"] = ["FACIAL_R_CheekInner"],
    };

    private static bool IsNonFacialBodyBoneForPoseAsset(string boneName)
    {
        var l = boneName.Trim().ToLowerInvariant();
        return l is "root" or "pelvis" or "hips" or "attach" or "faceattach" or "face_attach"
            or "spine_01" or "spine_02" or "spine_03" or "spine_04" or "spine_05"
            or "neck_01" or "neck_02" or "head"
            or "clavicle_l" or "clavicle_r" or "upperarm_l" or "upperarm_r"
            or "lowerarm_l" or "lowerarm_r" or "hand_l" or "hand_r"
            or "thigh_l" or "thigh_r" or "calf_l" or "calf_r" or "foot_l" or "foot_r"
            || l.StartsWith("ik_") || l.StartsWith("vb ") || l.StartsWith("weapon")
            || l.StartsWith("attach_emote");
    }

    private static bool IsCompanionFacialOrPropBone(string boneName)
    {
        var l = boneName.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(l)) return false;
        if (IsFacialBoneName(boneName)) return true;
        return l.Contains("jaw") || l.Contains("lip") || l.Contains("brow")
            || l.Contains("lid") || l.Contains("eye") || l.Contains("cheek")
            || l.Contains("nose") || l.Contains("nostril") || l.Contains("mouth")
            || l.Contains("tongue") || l.Contains("teeth") || l.Contains("chin")
            || l.Contains("muzzle") || l.Contains("snout") || l.Contains("whisker")
            || l.Contains("beard") || l.Contains("ear_") || l.StartsWith("ear")
            || l.StartsWith("hat") || l.StartsWith("feather")
            || l.StartsWith("attach_emote");
    }

    private static PoseAssetData? LoadConvertedPoseAsset(CUE4Parse.UE4.Objects.Engine.Animation.UPoseAsset? poseAsset)
    {
        if (poseAsset is null) return null;
        try
        {
            if (!CUE4Parse_Conversion.PoseAsset.PoseAssetConverter.TryConvert(poseAsset, out var conv))
                return null;
            var data = new PoseAssetData();
            try
            {
                if (poseAsset.Skeleton is not null && poseAsset.Skeleton.TryLoad<USkeleton>(out var pSkel) && pSkel is not null)
                {
                    var bInfos = pSkel.ReferenceSkeleton.FinalRefBoneInfo;
                    var bPoses = pSkel.ReferenceSkeleton.FinalRefBonePose;
                    int cnt = Math.Min(bInfos.Length, bPoses.Length);
                    var worldRots = new Quaternion[cnt];
                    for (int i = 0; i < cnt; i++)
                    {
                        var lr = ToGltfQuaternion(bPoses[i].Rotation);
                        int pi = bInfos[i].ParentIndex;
                        var parentWorld = (pi >= 0 && pi < i) ? worldRots[pi] : Quaternion.Identity;
                        worldRots[i] = Quaternion.Normalize(parentWorld * lr);
                        data.ParentWorldRestGltfByBone[bInfos[i].Name.Text] = parentWorld;
                    }
                }
            }
            catch { }
            foreach (var pose in conv.Poses)
            {
                if (string.IsNullOrWhiteSpace(pose.PoseName) || pose.Keys.Count == 0) continue;
                var list = new List<PoseAssetBoneDelta>();
                foreach (var k in pose.Keys)
                {
                    if (IsNonFacialBodyBoneForPoseAsset(k.BoneName)) continue;
                    var q = k.Rotation;
                    q.Normalize();
                    if (q.W < 0f) q = new FQuat(-q.X, -q.Y, -q.Z, -q.W);
                    if (k.Location.Size() < 1e-4f && MathF.Abs(1f - q.W) < 1e-5f) continue;
                    list.Add(new PoseAssetBoneDelta(k.BoneName, k.Location, q));
                }
                if (list.Count > 0)
                {
                    data.PosesByName[pose.PoseName] = list;
                }
            }
            return data.PosesByName.Count > 0 ? data : null;
        }
        catch
        {
            return null;
        }
    }

    private static Dictionary<string, List<(float Time, float Value)>> ExtractSequenceFloatCurves(
        UAnimationAsset? animAsset,
        out float totalDuration)
    {
        var result = new Dictionary<string, List<(float Time, float Value)>>(StringComparer.OrdinalIgnoreCase);
        float maxDur = 0f;
        totalDuration = 0f;
        if (animAsset is null) return result;

        void AddFromSeq(UAnimSequence seq, float timeOffset, float maxLocalDur)
        {
            float len = seq.SequenceLength > 0.01f ? seq.SequenceLength : (seq.NumFrames / 30f);
            float effectiveLen = maxLocalDur > 0.01f ? MathF.Min(len, maxLocalDur) : len;
            maxDur = MathF.Max(maxDur, timeOffset + effectiveLen);

            var curves = seq.CompressedCurveData?.FloatCurves;
            if (curves is null || curves.Length == 0) return;

            foreach (var fc in curves)
            {
                var name = fc.CurveName.Text;
                if (string.IsNullOrWhiteSpace(name)) continue;
                var keys = fc.FloatCurve?.Keys;
                if (keys is null || keys.Length == 0) continue;

                if (!result.TryGetValue(name, out var list))
                {
                    list = new List<(float Time, float Value)>(keys.Length);
                    result[name] = list;
                }
                foreach (var k in keys)
                {
                    if (maxLocalDur > 0.01f && k.Time > maxLocalDur + 0.02f) break;
                    float t = timeOffset + MathF.Max(0f, k.Time);
                    if (float.IsFinite(t) && float.IsFinite(k.Value))
                    {
                        if (list.Count == 0 || t > list[^1].Time + 0.0005f)
                            list.Add((t, k.Value));
                    }
                }
            }
        }

        if (animAsset is UAnimSequence directSeq)
        {
            AddFromSeq(directSeq, 0f, 0f);
        }
        else if (animAsset is UAnimMontage montage)
        {
            // Collect from main fullbody/default slot first, plus any Facial/Face slot
            foreach (var slotTrack in montage.SlotAnimTracks)
            {
                float cursor = 0f;
                foreach (var seg in slotTrack.AnimTrack.AnimSegments)
                {
                    if (!seg.AnimReference.TryLoad<UAnimSequence>(out var s) || s is null) continue;
                    float segStart = seg.StartPos > cursor ? seg.StartPos : cursor;
                    float segLen = seg.AnimEndTime > 0.01f ? seg.AnimEndTime : s.SequenceLength;
                    AddFromSeq(s, segStart, segLen);
                    cursor = segStart + segLen;
                }
            }
        }
        else if (animAsset is UAnimComposite comp)
        {
            float cursor = 0f;
            foreach (var seg in comp.AnimationTrack.AnimSegments)
            {
                if (!seg.AnimReference.TryLoad<UAnimSequence>(out var s) || s is null) continue;
                float segStart = seg.StartPos > cursor ? seg.StartPos : cursor;
                float segLen = seg.AnimEndTime > 0.01f ? seg.AnimEndTime : s.SequenceLength;
                AddFromSeq(s, segStart, segLen);
                cursor = segStart + segLen;
            }
        }

        totalDuration = maxDur;
        return result;
    }

    private static float SampleFloatCurve(List<(float Time, float Value)> keys, float tSec, float loopDuration = 0f)
    {
        if (keys.Count == 0) return 0f;
        if (keys.Count == 1) return keys[0].Value;
        float t = tSec;
        if (loopDuration > 0.05f && t > loopDuration)
            t = t % loopDuration;
        if (t <= keys[0].Time) return keys[0].Value;
        if (t >= keys[^1].Time) return keys[^1].Value;

        int lo = 0, hi = keys.Count - 1;
        while (lo + 1 < hi)
        {
            int mid = (lo + hi) >> 1;
            if (keys[mid].Time <= t) lo = mid;
            else hi = mid;
        }
        float dt = keys[hi].Time - keys[lo].Time;
        if (dt <= 1e-6f) return keys[lo].Value;
        float alpha = (t - keys[lo].Time) / dt;
        return keys[lo].Value + (keys[hi].Value - keys[lo].Value) * alpha;
    }

    private static FQuat ScaleAdditiveQuat(FQuat deltaQ, float weight)
    {
        float w = Math.Clamp(weight, -1.25f, 1.25f);
        if (MathF.Abs(w) < 1e-4f) return FQuat.Identity;
        var q = deltaQ;
        q.Normalize();
        if (q.W < 0f) q = new FQuat(-q.X, -q.Y, -q.Z, -q.W);
        if (w < 0f)
        {
            q = new FQuat(-q.X, -q.Y, -q.Z, q.W);
            w = -w;
        }
        float clampedW = Math.Clamp(q.W, -1f, 1f);
        float halfAngle = MathF.Acos(clampedW);
        if (halfAngle < 1e-5f) return FQuat.Identity;
        float sinHalf = MathF.Sin(halfAngle);
        if (sinHalf < 1e-5f) return FQuat.Identity;
        float scaledHalf = Math.Clamp(halfAngle * w, 0f, MathF.PI * 0.45f);
        float s = MathF.Sin(scaledHalf) / sinHalf;
        var outQ = new FQuat(q.X * s, q.Y * s, q.Z * s, MathF.Cos(scaledHalf));
        outQ.Normalize();
        return outQ;
    }

    private static Dictionary<string, (FQuat DeltaRot, FVector DeltaPos)> EvaluatePoseAssetAtTime(
        PoseAssetData poseAsset,
        Dictionary<string, List<(float Time, float Value)>> curves,
        float tSec,
        float curveLoopDuration = 0f)
    {
        var acc = new Dictionary<string, (FQuat Rot, FVector Pos)>(StringComparer.OrdinalIgnoreCase);

        void ApplyPose(List<PoseAssetBoneDelta> deltas, float weight)
        {
            foreach (var d in deltas)
            {
                var stepQ = ScaleAdditiveQuat(d.Rotation, weight);
                var stepP = d.Location * weight;
                if (acc.TryGetValue(d.BoneName, out var cur))
                {
                    var nextQ = stepQ * cur.Rot;
                    nextQ.Normalize();
                    acc[d.BoneName] = (nextQ, cur.Pos + stepP);
                }
                else
                {
                    acc[d.BoneName] = (stepQ, stepP);
                }
            }
        }

        foreach (var kv in curves)
        {
            var cName = kv.Key;
            if (cName.Equals("bypass_poseasset", StringComparison.OrdinalIgnoreCase)
                || cName.Equals("isemote", StringComparison.OrdinalIgnoreCase)
                || cName.Equals("mask_geo", StringComparison.OrdinalIgnoreCase)
                || cName.Contains("backpack", StringComparison.OrdinalIgnoreCase)
                || cName.Contains("pupil", StringComparison.OrdinalIgnoreCase)
                || cName.Contains("disablecloak", StringComparison.OrdinalIgnoreCase))
                continue;

            float w = SampleFloatCurve(kv.Value, tSec, curveLoopDuration);
            if (MathF.Abs(w) < 0.003f) continue;

            if (poseAsset.PosesByName.TryGetValue(cName, out var exactDeltas))
            {
                ApplyPose(exactDeltas, w);
            }
            else if (PoseCurveAliases.TryGetValue(cName, out var aliases))
            {
                foreach (var al in aliases)
                {
                    if (poseAsset.PosesByName.TryGetValue(al, out var alDeltas))
                        ApplyPose(alDeltas, w);
                }
            }
        }

        return acc;
    }

    private static PoseAssetData? ResolveCompanionPoseAsset(
        DefaultFileProvider provider,
        UObject companionObj,
        List<ResolvedMeshPart> parts)
    {
        var folders = new List<string>();
        foreach (var part in parts)
        {
            if (part.SkeletalMesh is null) continue;
            var p = NormalizeAssetObjectPath(part.SkeletalMesh.GetPathName());
            int slash = p.LastIndexOf('/');
            if (slash > 0) folders.Add(p[..slash]);
            if (slash > 0)
            {
                int parentSlash = p.LastIndexOf('/', slash - 1);
                if (parentSlash > 0) folders.Add(p[..parentSlash]);
            }
        }
        var stem = ExtractCosmeticStem(companionObj.Name);
        var stemLower = stem.ToLowerInvariant();

        var candidates = new List<(string PkgPath, int Score)>();
        foreach (var key in provider.Files.Keys)
        {
            if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
            if (!key.Contains("PoseAsset", StringComparison.OrdinalIgnoreCase)) continue;
            var norm = key.Replace('\\', '/');
            var lower = norm.ToLowerInvariant();
            if (!lower.Contains("cosmeticcompanions/content/")) continue;

            int score = -1;
            foreach (var fld in folders)
            {
                var fldNorm = fld.TrimStart('/').Replace("CosmeticCompanions/", "CosmeticCompanions/Content/", StringComparison.OrdinalIgnoreCase);
                if (lower.Contains(fldNorm.ToLowerInvariant()))
                {
                    score = Math.Max(score, 200);
                }
            }
            if (score < 0 && !string.IsNullOrEmpty(stemLower) && (lower.Contains("/" + stemLower + "/") || Path.GetFileNameWithoutExtension(lower).Contains(stemLower)))
            {
                score = 150;
            }
            if (score > 0)
            {
                if (lower.Contains("face_poseasset") || lower.Contains("biped_poseasset") || lower.Contains("quadruped_poseasset"))
                    score += 20;
                candidates.Add((norm[..^7], score));
            }
        }

        foreach (var (pkgPath, _) in candidates.OrderByDescending(c => c.Score).Take(4))
        {
            if (provider.TryLoadPackageObject(pkgPath, out var obj) && obj is CUE4Parse.UE4.Objects.Engine.Animation.UPoseAsset pa)
            {
                var loaded = LoadConvertedPoseAsset(pa);
                if (loaded is not null) return loaded;
            }
        }
        return null;
    }

    private static PoseAssetData? ResolveDefaultBaseHeadPoseAsset(DefaultFileProvider provider, bool isFemale)
    {
        string[] paths = isFemale
            ? [
                "FortniteGame/Content/Characters/Player/Female/Medium/Heads/F_MED_CAU_Jane_Head_01/Meshes/F_MED_CAU_Jane_Head_01_PoseAsset",
                "FortniteGame/Plugins/GameFeatures/BRCosmetics/Content/Characters/Player/Female/Medium/Heads/F_MED_IND_Valor_Head_01/Meshes/F_MED_IND_Valor_Head_01_PoseAsset",
                "FortniteGame/Plugins/GameFeatures/BRCosmetics/Content/Characters/Player/Male/Medium/Heads/M_MED_ASN_Stealth/Meshes/M_MED_ASN_Stealth_Head_01_PoseAsset"
            ]
            : [
                "FortniteGame/Plugins/GameFeatures/BRCosmetics/Content/Characters/Player/Male/Medium/Heads/M_MED_ASN_Stealth/Meshes/M_MED_ASN_Stealth_Head_01_PoseAsset",
                "FortniteGame/Content/Characters/Player/Female/Medium/Heads/F_MED_CAU_Jane_Head_01/Meshes/F_MED_CAU_Jane_Head_01_PoseAsset"
            ];

        foreach (var p in paths)
        {
            if (provider.TryLoadPackageObject(p, out var obj) && obj is CUE4Parse.UE4.Objects.Engine.Animation.UPoseAsset pa)
            {
                var loaded = LoadConvertedPoseAsset(pa);
                if (loaded is not null) return loaded;
            }
        }
        return null;
    }

    private static bool DetectSkinIsFemale(UObject skinObj)
    {
        foreach (var p in skinObj.Properties)
        {
            var pName = p.Name.Text ?? "";
            var valStr = p.Tag?.GenericValue?.ToString() ?? "";
            if (pName.Equals("Gender", StringComparison.OrdinalIgnoreCase)
                && valStr.Contains("Female", StringComparison.OrdinalIgnoreCase))
                return true;
        }
        return skinObj.Name.Contains("_F_", StringComparison.OrdinalIgnoreCase);
    }

    private static PoseAssetData? ResolveSkinHeadPoseAsset(
        DefaultFileProvider provider,
        UObject skinObj,
        List<ResolvedMeshPart> parts)
    {
        // 1. Check sibling *PoseAsset* right inside the Skin's Head mesh folder (e.g. F_MED_DryerPawn_Head_PoseAsset, M_MED_ToteYurt_Head_PoseAsset)
        var headFolders = new List<string>();
        foreach (var part in parts)
        {
            if (part.SkeletalMesh is null) continue;
            var p = NormalizeAssetObjectPath(part.SkeletalMesh.GetPathName());
            bool looksHead = part.PartType.Equals("head", StringComparison.OrdinalIgnoreCase)
                || p.Contains("/Heads/", StringComparison.OrdinalIgnoreCase)
                || part.Name.Contains("_Head", StringComparison.OrdinalIgnoreCase);
            if (!looksHead) continue;
            int slash = p.LastIndexOf('/');
            if (slash > 0) headFolders.Add(p[..slash]);
        }

        if (headFolders.Count > 0)
        {
            var candidates = new List<(string PkgPath, int Score)>();
            foreach (var key in provider.Files.Keys)
            {
                if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                if (!key.Contains("PoseAsset", StringComparison.OrdinalIgnoreCase)) continue;
                var norm = key.Replace('\\', '/');
                var lower = norm.ToLowerInvariant();
                foreach (var hf in headFolders)
                {
                    var seg = hf.TrimStart('/');
                    if (seg.StartsWith("BRCosmetics/", StringComparison.OrdinalIgnoreCase))
                        seg = "BRCosmetics/Content/" + seg["BRCosmetics/".Length..];
                    else if (seg.StartsWith("Game/", StringComparison.OrdinalIgnoreCase))
                        seg = "FortniteGame/Content/" + seg["Game/".Length..];
                    if (lower.Contains(seg.ToLowerInvariant()))
                    {
                        int sc = 100;
                        if (lower.Contains("nojaw") || lower.Contains("mutejaw") || lower.Contains("masked")) sc -= 20;
                        candidates.Add((norm[..^7], sc));
                        break;
                    }
                }
            }
            foreach (var (pkgPath, _) in candidates.OrderByDescending(c => c.Score).Take(3))
            {
                if (provider.TryLoadPackageObject(pkgPath, out var obj) && obj is CUE4Parse.UE4.Objects.Engine.Animation.UPoseAsset pa)
                {
                    var loaded = LoadConvertedPoseAsset(pa);
                    if (loaded is not null) return loaded;
                }
            }
        }

        // 2. Fallback to universal Fortnite Female / Male Base Head PoseAsset
        return ResolveDefaultBaseHeadPoseAsset(provider, DetectSkinIsFemale(skinObj));
    }

    private static UAnimationAsset? ResolveDefaultFacialIdleAsset(DefaultFileProvider provider)
    {
        foreach (var path in new[]
        {
            "FortniteGame/Content/Animation/Game/MainPlayer/Facial/DefaultFaceIdle_Frontend_Add",
            "FortniteGame/Plugins/GameFeatures/BRCosmetics/Content/Animation/Game/MainPlayer/Facial/Default_Facial_Idle_Serious"
        })
        {
            if (provider.TryLoadPackageObject(path, out var obj) && obj is UAnimationAsset anim)
                return anim;
        }
        return null;
    }

    private static UAnimationAsset? ResolveSkinFacialIdleSequence(
        DefaultFileProvider provider,
        UObject skinObj,
        List<ResolvedMeshPart> parts)
    {
        // 1. Check for per-skin custom FaceIdle sibling inside the Head folder (e.g. M_MED_ToteYurt_FaceIdle_Legacy)
        foreach (var part in parts)
        {
            if (part.SkeletalMesh is null) continue;
            var p = NormalizeAssetObjectPath(part.SkeletalMesh.GetPathName());
            if (!part.PartType.Equals("head", StringComparison.OrdinalIgnoreCase) && !p.Contains("/Heads/", StringComparison.OrdinalIgnoreCase))
                continue;
            int slash = p.LastIndexOf('/');
            if (slash <= 0) continue;
            var seg = p[..slash].TrimStart('/');
            if (seg.StartsWith("BRCosmetics/", StringComparison.OrdinalIgnoreCase))
                seg = "BRCosmetics/Content/" + seg["BRCosmetics/".Length..];
            else if (seg.StartsWith("Game/", StringComparison.OrdinalIgnoreCase))
                seg = "FortniteGame/Content/" + seg["Game/".Length..];
            var segLower = seg.ToLowerInvariant();

            foreach (var key in provider.Files.Keys)
            {
                if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                var norm = key.Replace('\\', '/');
                var lower = norm.ToLowerInvariant();
                if (!lower.Contains(segLower)) continue;
                if (lower.Contains("face_idle") || lower.Contains("faceidle") || lower.Contains("facial_idle"))
                {
                    if (provider.TryLoadPackageObject(norm[..^7], out var obj) && obj is UAnimationAsset customFaceIdle)
                        return customFaceIdle;
                }
            }
        }

        // 2. Official Fortnite Lobby Facial Idle (natural blinking + gentle smile + subtle eye darts!)
        return ResolveDefaultFacialIdleAsset(provider);
    }

    /// <summary>
    /// Discovers additional genuine Fortnite animations for a Sidekick/Companion beyond LobbyIdle and CompanionEmote:
    /// Interact (HiFive / Pet), ReactHappy (Dance / Celebrate), and ActionExtra (Sleep / Eat / Kick / Sit).
    /// </summary>
    private static List<(string ClipName, UAnimationAsset Anim)> ResolveCompanionExtraAnimations(
        DefaultFileProvider provider,
        UObject companionObj,
        UAnimationAsset? primaryIdle,
        UAnimationAsset? primaryEmote)
    {
        var extras = new List<(string ClipName, UAnimationAsset Anim)>();
        var usedPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (primaryIdle is not null) usedPaths.Add(primaryIdle.GetPathName());
        if (primaryEmote is not null) usedPaths.Add(primaryEmote.GetPathName());

        var stem = ExtractCosmeticStem(companionObj.Name);
        var stemLower = stem.ToLowerInvariant();
        string? baseFolderPrefix = null;
        if (primaryIdle is not null)
        {
            var p = NormalizeAssetObjectPath(primaryIdle.GetPathName());
            int aIdx = p.IndexOf("/Animation/", StringComparison.OrdinalIgnoreCase);
            if (aIdx > 0) baseFolderPrefix = p[..aIdx].ToLowerInvariant().Replace("/cosmeticcompanions/", "cosmeticcompanions/content/");
        }

        UAnimationAsset? interactAnim = null;
        int interactScore = -1;
        UAnimationAsset? happyAnim = null;
        int happyScore = -1;
        UAnimationAsset? actionAnim = null;
        int actionScore = -1;

        static bool IsBadExtra(string lower)
        {
            return lower.Contains("playersync") || lower.Contains("_cmm") || lower.Contains("_cmf")
                || lower.Contains("minifig") || lower.Contains("juno") || lower.Contains("_prop")
                || lower.Contains("blendspace") || lower.Contains("bs_") || lower.Contains("_pose")
                || lower.Contains("loco_") || lower.Contains("walk") || lower.Contains("run")
                || lower.Contains("sprint") || lower.Contains("swim") || lower.Contains("glide")
                || lower.Contains("fall") || lower.Contains("land") || lower.Contains("jump")
                || lower.Contains("turn") || lower.Contains("_trans_") || lower.Contains("_out.");
        }

        void ConsiderExtra(UAnimationAsset? anim, int bonus = 0)
        {
            if (anim is null) return;
            if (anim is not UAnimSequence && anim is not UAnimMontage) return;
            if (usedPaths.Contains(anim.GetPathName())) return;
            if (anim is UAnimSequence uSeq && uSeq.AdditiveAnimType != EAdditiveAnimationType.AAT_None) return;

            var nameLower = anim.Name.ToLowerInvariant();
            var pathLower = anim.GetPathName().ToLowerInvariant();
            if (IsBadExtra(nameLower) || IsBadExtra(pathLower)) return;
            if (nameLower.Contains("_add") || nameLower.Contains("additive")) return;
            if (nameLower.Contains("gadget") || nameLower.Contains("ball") || nameLower.Contains("toy")) return;

            // Skip tiny prop-only helper sequences (< 24 bone tracks) OR human/player mannequin montages
            // so Interact/React are ALWAYS full-body pet animations matching the companion's skeleton!
            try
            {
                static bool IsIncompatibleCompanionSkeleton(UAnimationAsset a)
                {
                    var skName = (a.Skeleton?.Name ?? "").ToLowerInvariant();
                    if (skName.Contains("fortnite_base") || skName.Contains("mannequin")
                        || skName.Contains("metahuman") || skName.Contains("player_skel"))
                        return true;
                    return false;
                }
                if (IsIncompatibleCompanionSkeleton(anim)) return;
                if (anim is UAnimSequence checkSeq)
                {
                    if (checkSeq.CompressedTrackToSkeletonMapTable.Length is > 0 and < 24)
                        return;
                }
                else if (anim is UAnimMontage checkMont)
                {
                    int maxTracks = 0;
                    foreach (var st in checkMont.SlotAnimTracks)
                    {
                        foreach (var sg in st.AnimTrack.AnimSegments)
                        {
                            if (sg.AnimReference.TryLoad<UAnimSequence>(out var innerSeq) && innerSeq is not null)
                            {
                                if (IsIncompatibleCompanionSkeleton(innerSeq)) return;
                                int trk = innerSeq.CompressedTrackToSkeletonMapTable.Length;
                                if (trk > maxTracks) maxTracks = trk;
                            }
                        }
                    }
                    if (maxTracks > 0 && maxTracks < 24) return;
                }
            }
            catch { }

            int ownBonus = (!string.IsNullOrEmpty(stemLower) && (nameLower.Contains(stemLower) || pathLower.Contains("/" + stemLower + "/"))) ? 80 : 0;

            if (nameLower.Contains("interact") || nameLower.Contains("hifive") || nameLower.Contains("pet_"))
            {
                int sc = 100 + ownBonus + bonus + (anim is UAnimSequence ? 10 : 0);
                if (sc > interactScore) { interactScore = sc; interactAnim = anim; }
            }
            else if (nameLower.Contains("nondance") || nameLower.Contains("react_happy") || nameLower.Contains("excited")
                || nameLower.Contains("celebrate") || nameLower.Contains("happy") || nameLower.Contains("dance") || nameLower.Contains("cheer"))
            {
                int sc = 90 + ownBonus + bonus + (nameLower.Contains("_lp") ? 15 : 0) + (anim is UAnimSequence ? 10 : 0);
                if (sc > happyScore) { happyScore = sc; happyAnim = anim; }
            }
            else if (nameLower.Contains("sleep") || nameLower.Contains("eat") || nameLower.Contains("sit")
                || nameLower.Contains("curious") || nameLower.Contains("bored") || nameLower.Contains("action")
                || nameLower.Contains("antic") || nameLower.Contains("fidget") || nameLower.Contains("react"))
            {
                int sc = 80 + ownBonus + bonus + (anim is UAnimSequence ? 10 : 0);
                if (sc > actionScore) { actionScore = sc; actionAnim = anim; }
            }
        }

        // 1. InteractionSceneAsset (CAS_*_Interact)
        if (TryLoadReferencedObject<UObject>(companionObj, "InteractionSceneAsset", out var interactCas) && interactCas is not null)
        {
            void WalkCas(object? v, int d)
            {
                if (v is null || d > 10) return;
                if (v is FSoftObjectPath sp && !string.IsNullOrWhiteSpace(sp.AssetPathName.Text))
                {
                    var lp = sp.AssetPathName.Text.ToLowerInvariant();
                    if (!IsBadExtra(lp) && (lp.Contains("interact") || lp.Contains("anim") || lp.Contains("hifive")))
                    {
                        try { if (sp.TryLoad<UAnimationAsset>(out var a) && a is not null) ConsiderExtra(a, 50); } catch { }
                    }
                }
                else if (v is FPackageIndex pi && !pi.IsNull)
                {
                    try { if (pi.TryLoad<UAnimationAsset>(out var a) && a is not null) ConsiderExtra(a, 50); } catch { }
                }
                else if (v is FStructFallback fb)
                {
                    foreach (var pr in fb.Properties)
                    {
                        if (pr.Name.Text.Equals("Role", StringComparison.OrdinalIgnoreCase)
                            && (pr.Tag?.GenericValue?.ToString() ?? "").Contains("player", StringComparison.OrdinalIgnoreCase))
                            return;
                    }
                    foreach (var pr in fb.Properties) WalkCas(pr.Tag?.GenericValue, d + 1);
                }
                else if (v is FScriptStruct ss) WalkCas(ss.StructType, d + 1);
                else if (v is FInstancedStruct ins) WalkCas(ins.NonConstStruct, d + 1);
                else if (v is UScriptArray arr) { foreach (var e in arr.Properties) WalkCas(e.GenericValue, d + 1); }
                else if (v is FStructFallback[] arrFb) { foreach (var e in arrFb) WalkCas(e, d + 1); }
            }
            foreach (var p in interactCas.Properties) WalkCas(p.Tag?.GenericValue, 0);
        }

        // 2. Scan pet's own Animation/ folder (+ base animation folder such as FrankenLaze/CreativeCompanion!)
        var animFiles = new List<(string PkgPath, int Prio)>();
        foreach (var key in provider.Files.Keys)
        {
            if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
            var norm = key.Replace('\\', '/');
            var lower = norm.ToLowerInvariant();
            if (!lower.Contains("/animation/")) continue;
            if (!lower.Contains("cosmeticcompanions/") && !lower.Contains("creativecompanion/")) continue;
            if (IsBadExtra(lower) || lower.Contains("_add.uasset") || lower.Contains("emote")) continue;

            bool isOwn = !string.IsNullOrEmpty(stemLower) && lower.Contains("/" + stemLower + "/");
            bool isBase = baseFolderPrefix is not null && lower.Contains(baseFolderPrefix);
            if (!isOwn && !isBase) continue;

            var fn = Path.GetFileNameWithoutExtension(lower);
            if (fn.Contains("interact") || fn.Contains("hifive") || fn.Contains("nondance")
                || fn.Contains("happy") || fn.Contains("excited") || fn.Contains("celebrate")
                || fn.Contains("sleep") || fn.Contains("eat") || fn.Contains("sit")
                || fn.Contains("curious") || fn.Contains("action") || fn.Contains("react"))
            {
                animFiles.Add((norm[..^7], (isOwn ? 100 : 50) + (fn.EndsWith("_m") || fn.EndsWith("_montage") ? 0 : 15)));
            }
        }

        foreach (var (pkgPath, prio) in animFiles.OrderByDescending(x => x.Prio).Take(16))
        {
            if (provider.TryLoadPackageObject(pkgPath, out var obj) && obj is UAnimationAsset a)
                ConsiderExtra(a, prio >= 100 ? 40 : 0);
        }

        if (interactAnim is not null && usedPaths.Add(interactAnim.GetPathName()))
            extras.Add(("Interact", interactAnim));
        if (happyAnim is not null && usedPaths.Add(happyAnim.GetPathName()))
            extras.Add(("ReactHappy", happyAnim));
        if (actionAnim is not null && usedPaths.Add(actionAnim.GetPathName()))
            extras.Add(("ActionExtra", actionAnim));

        return extras;
    }

    /// <summary>
    /// Resolves genuine Fortnite Glider skeletal animations (Deploy/Open, Glide/Idle, Close/Retract)
    /// from AnimClass (*_Glider_AnimBP CDO AnimGraphNodes) and sibling animation folders,
    /// strictly verifying skeleton bone compatibility so player animations are never misattached.
    /// </summary>
    private static (UAnimationAsset? DeployAnim, UAnimationAsset? IdleAnim, UAnimationAsset? CloseAnim) ResolveGliderAnimations(
        DefaultFileProvider provider,
        UObject gliderObj,
        List<ResolvedMeshPart> parts)
    {
        var primarySkel = parts.FirstOrDefault(p => p.SkeletalMesh is not null)?.SkeletalMesh;
        if (primarySkel is null) return (null, null, null);

        var meshBones = new HashSet<string>(
            primarySkel.ReferenceSkeleton?.FinalRefBoneInfo?.Select(b => b.Name.Text) ?? [],
            StringComparer.OrdinalIgnoreCase);
        if (meshBones.Count == 0) return (null, null, null);

        var candidates = new List<(UAnimSequence Seq, int PriorityBonus)>();
        var seenPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        bool IsCompatibleGliderSeq(UAnimSequence seq)
        {
            var n = seq.Name.ToLowerInvariant();
            if (n.Contains("_player") || n.Contains("player_") || n.StartsWith("cmm_") || n.StartsWith("cmf_")
                || n.Contains("_male_") || n.Contains("_female_") || n.Contains("skydive_male") || n.Contains("skydive_female"))
                return false;
            try
            {
                if (seq.Skeleton is not null && !seq.Skeleton.IsNull && seq.Skeleton.TryLoad<USkeleton>(out var sk) && sk is not null)
                {
                    var skBones = sk.ReferenceSkeleton?.FinalRefBoneInfo?.Select(b => b.Name.Text) ?? [];
                    int overlap = skBones.Count(b => meshBones.Contains(b));
                    if (overlap >= 1) return true;
                    return false;
                }
            }
            catch { }
            return true;
        }

        void AddCandidate(UObject? obj, int bonus)
        {
            if (obj is null) return;
            UAnimSequence? seq = obj as UAnimSequence;
            if (seq is null && obj is UAnimMontage mont)
            {
                seq = mont.SlotAnimTracks?
                    .SelectMany(st => st.AnimTrack.AnimSegments)
                    .Select(seg => seg.AnimReference?.Load<UAnimSequence>())
                    .FirstOrDefault(s => s is not null);
            }
            if (seq is null) return;
            var path = seq.GetPathName();
            if (!seenPaths.Add(path)) return;
            if (!IsCompatibleGliderSeq(seq)) return;
            candidates.Add((seq, bonus));
        }

        void ScanPropsForAnims(List<FPropertyTag>? props, int bonus, int depth)
        {
            if (props is null || depth > 5) return;
            foreach (var p in props)
            {
                var val = p.Tag?.GenericValue;
                if (val is null) continue;
                ScanValForAnims(val, bonus, depth);
            }
        }

        void ScanValForAnims(object val, int bonus, int depth)
        {
            if (depth > 5) return;
            if (val is FPackageIndex pi && !pi.IsNull)
            {
                var rName = pi.ResolvedObject?.Name.Text ?? "";
                if (rName.Contains("AnimBP", StringComparison.OrdinalIgnoreCase)
                    || rName.Contains("Skeleton", StringComparison.OrdinalIgnoreCase)
                    || rName.Contains("Material", StringComparison.OrdinalIgnoreCase))
                    return;
                try
                {
                    if (pi.TryLoad(out var loaded) && loaded is UAnimSequence or UAnimMontage)
                        AddCandidate(loaded, bonus);
                }
                catch { }
            }
            else if (val is FSoftObjectPath sp && !string.IsNullOrWhiteSpace(sp.AssetPathName.Text))
            {
                var pt = sp.AssetPathName.Text;
                if (pt.Contains("/Animation/", StringComparison.OrdinalIgnoreCase)
                    || pt.Contains("Glider", StringComparison.OrdinalIgnoreCase)
                    || pt.Contains("Umbrella", StringComparison.OrdinalIgnoreCase))
                {
                    try
                    {
                        if (sp.TryLoad(out var loaded) && loaded is UAnimSequence or UAnimMontage)
                            AddCandidate(loaded, bonus);
                    }
                    catch { }
                }
            }
            else if (val is FInstancedStruct inst && inst.NonConstStruct is FStructFallback instFb)
            {
                ScanPropsForAnims(instFb.Properties, bonus, depth + 1);
            }
            else if (val is FInstancedStruct[] instArr)
            {
                foreach (var it in instArr)
                    if (it.NonConstStruct is FStructFallback itFb)
                        ScanPropsForAnims(itFb.Properties, bonus, depth + 1);
            }
            else if (val is FStructFallback fb)
            {
                ScanPropsForAnims(fb.Properties, bonus, depth + 1);
            }
            else if (val is FScriptStruct st && st.StructType is FStructFallback stFb)
            {
                ScanPropsForAnims(stFb.Properties, bonus, depth + 1);
            }
            else if (val is UScriptArray arr)
            {
                foreach (var elem in arr.Properties)
                    if (elem.GenericValue is not null)
                        ScanValForAnims(elem.GenericValue, bonus, depth + 1);
            }
            else if (val is UScriptMap map)
            {
                foreach (var kv in map.Properties)
                {
                    if (kv.Key?.GenericValue is not null)
                        ScanValForAnims(kv.Key.GenericValue, bonus, depth + 1);
                    if (kv.Value?.GenericValue is not null)
                        ScanValForAnims(kv.Value.GenericValue, bonus, depth + 1);
                }
            }
        }

        // 1. Inspect AnimClass (*_Glider_AnimBP) CDO & package exports
        string? animBpDir = null;
        if (TryLoadReferencedObject<UObject>(gliderObj, "AnimClass", out var animBpObj) && animBpObj?.Owner is not null)
        {
            var animBpPath = animBpObj.Owner.Name.Replace('\\', '/');
            int lastSlash = animBpPath.LastIndexOf('/');
            if (lastSlash > 0) animBpDir = animBpPath[..lastSlash];

            try
            {
                foreach (var exp in animBpObj.Owner.GetExports())
                {
                    ScanPropsForAnims(exp.Properties, 100, 0);
                }
            }
            catch { }
        }

        // 2. Scan AnimClass folder, SkeletalMesh parent folder, AND /Skydive/ParaGlide/<stem>/ for glider UAnimSequence assets
        var searchDirs = new List<(string Dir, int Bonus)>();
        if (!string.IsNullOrWhiteSpace(animBpDir))
        {
            searchDirs.Add((animBpDir + "/", 80));
        }
        var skelPkgPath = primarySkel.Owner?.Name.Replace('\\', '/') ?? "";
        int skSlash = skelPkgPath.LastIndexOf('/');
        if (skSlash > 0)
        {
            var meshDir = skelPkgPath[..skSlash];
            int parentSlash = meshDir.LastIndexOf('/');
            var gliderRootDir = parentSlash > 0 ? meshDir[..parentSlash] : meshDir;
            searchDirs.Add((gliderRootDir + "/", 50));
        }

        // Also match by glider / AnimBP / mesh stem inside /Skydive/ParaGlide/ (catches CombatDoll, Umbrella_Solo_Mark_II, etc.)
        var stemTokens = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void AddStem(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return;
            var s = raw.Replace("_Glider_AnimBP_C", "", StringComparison.OrdinalIgnoreCase)
                .Replace("_Glider_AnimBP", "", StringComparison.OrdinalIgnoreCase)
                .Replace("_AnimBP_C", "", StringComparison.OrdinalIgnoreCase)
                .Replace("_AnimBP", "", StringComparison.OrdinalIgnoreCase)
                .Replace("_Glider", "", StringComparison.OrdinalIgnoreCase)
                .Replace("Glider_", "", StringComparison.OrdinalIgnoreCase)
                .Replace("Umbrella_", "", StringComparison.OrdinalIgnoreCase)
                .Trim('_');
            if (s.Length >= 4) stemTokens.Add(s);
            var compact = s.Replace("_", "");
            if (compact.Length >= 4) stemTokens.Add(compact);
        }
        AddStem(gliderObj.Name);
        AddStem(primarySkel.Name);
        if (animBpObj is not null) AddStem(animBpObj.Name);

        var scannedFiles = new List<(string PkgPath, int Bonus)>();
        foreach (var (dir, bonus) in searchDirs)
        {
            // Match either full path or relative suffix without mount root
            var dirNorm = dir.TrimStart('/');
            int firstSlash = dirNorm.IndexOf('/');
            var dirTail = firstSlash > 0 ? dirNorm[firstSlash..] : "/" + dirNorm;
            foreach (var k in provider.Files.Keys)
            {
                if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                var kn = k.Replace('\\', '/');
                if (!kn.Contains(dirTail, StringComparison.OrdinalIgnoreCase)) continue;
                var fn = Path.GetFileNameWithoutExtension(kn).ToLowerInvariant();
                if (fn.Contains("animbp") || fn.Contains("skeleton") || fn.Contains("physics")
                    || fn.Contains("_player") || fn.Contains("player_") || fn.StartsWith("cmm_") || fn.StartsWith("cmf_")
                    || fn.StartsWith("t_") || fn.StartsWith("mi_") || fn.StartsWith("m_") || fn.StartsWith("ns_"))
                    continue;
                if (fn.Contains("open") || fn.Contains("deploy") || fn.Contains("idle") || fn.Contains("glide")
                    || fn.Contains("close") || fn.Contains("loop") || fn.Contains("hover") || fn.Contains("unfold")
                    || fn.Contains("anim") || fn.Contains("fly") || fn.Contains("intro") || fn.Contains("into")
                    || fn.Contains("frontend") || fn.Contains("start"))
                {
                    scannedFiles.Add((kn[..^7], bonus));
                }
            }
        }
        if (stemTokens.Count > 0)
        {
            foreach (var k in provider.Files.Keys)
            {
                if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                var kn = k.Replace('\\', '/');
                if (!kn.Contains("/ParaGlide/", StringComparison.OrdinalIgnoreCase)) continue;
                if (!stemTokens.Any(st => kn.Contains(st, StringComparison.OrdinalIgnoreCase))) continue;
                var fn = Path.GetFileNameWithoutExtension(kn).ToLowerInvariant();
                if (fn.Contains("animbp") || fn.Contains("animset") || fn.Contains("player")
                    || fn.StartsWith("cmm_") || fn.StartsWith("cmf_") || fn.Contains("_male_") || fn.Contains("_female_"))
                    continue;
                if (fn.Contains("open") || fn.Contains("deploy") || fn.Contains("idle") || fn.Contains("glide")
                    || fn.Contains("close") || fn.Contains("loop") || fn.Contains("unfold") || fn.Contains("intro")
                    || fn.Contains("into") || fn.Contains("frontend"))
                {
                    scannedFiles.Add((kn[..^7], 75));
                }
            }
        }

        foreach (var (pkgPath, bonus) in scannedFiles.DistinctBy(x => x.PkgPath, StringComparer.OrdinalIgnoreCase).Take(32))
        {
            try
            {
                if (provider.TryLoadPackage(pkgPath, out var animPkg) && animPkg is not null)
                {
                    foreach (var exp in animPkg.GetExports())
                    {
                        if (exp is UAnimSequence or UAnimMontage)
                            AddCandidate(exp, bonus);
                    }
                }
            }
            catch { }
        }

        UAnimSequence? bestDeploy = null;
        int bestDeployScore = -1;
        UAnimSequence? bestIdle = null;
        int bestIdleScore = -1;
        UAnimSequence? bestClose = null;
        int bestCloseScore = -1;

        foreach (var (seq, bonus) in candidates)
        {
            var fn = seq.Name.ToLowerInvariant();
            bool isLeanOrDir = fn.Contains("lean_") || fn.Contains("_lean") || fn.Contains("turn_")
                || fn.Contains("_turn") || fn.Contains("bank_") || fn.Contains("_left") || fn.Contains("_right")
                || fn.Contains("_forward") || fn.Contains("_fwd") || fn.Contains("_back");
            bool isPose = fn.Contains("_pose") || fn.EndsWith("pose");
            bool isOpenIdle = fn.Contains("open_idle") || fn.Contains("open_loop") || fn.Contains("opened_idle");
            bool isClosedToOpen = fn.Contains("closed_to_open") || fn.Contains("close_to_open") || fn.Contains("closed2open");
            bool isOpenToClose = fn.Contains("open_to_close") || fn.Contains("open_to_closed") || fn.Contains("open2close");
            bool isIntoDeploy = fn.Contains("_into") && !isLeanOrDir && !fn.Contains("_out");

            // Deploy / Open (Fortnite gliders use *_Into_FrontEnd_*, *_FrontEnd_Into_*, *_Into_GLIDER, *_Closed_To_Open, *_Open, *_Deploy)
            if (seq.SequenceLength >= 0.08f && !isPose
                && (isIntoDeploy || isClosedToOpen || fn.Contains("open") || fn.Contains("deploy") || fn.Contains("unfold")
                    || fn.Contains("expand") || fn.Contains("intro") || fn.Contains("activate"))
                && !isOpenToClose && (isClosedToOpen || !fn.Contains("close")) && !isOpenIdle && !fn.Contains("loop"))
            {
                int sc = bonus + 40;
                if (isIntoDeploy && fn.Contains("frontend")) sc += 70;
                else if (isIntoDeploy) sc += 55;
                else if (isClosedToOpen || fn.EndsWith("_open") || fn.Contains("glider_open") || fn.Contains("deploy")) sc += 40;
                if (fn.Contains("to_idle") || fn.Contains("transition")) sc += 10;
                if (fn.Contains("additive") || fn.Contains("_add") || fn.Contains("jitter")) sc -= 50;
                if (sc > bestDeployScore) { bestDeployScore = sc; bestDeploy = seq; }
            }

            // Idle / Glide / Hover / FrontEnd_GLIDER
            bool isFrontEndIdle = fn.Contains("frontend") && !isIntoDeploy && !fn.Contains("close") && !isPose;
            if (seq.SequenceLength >= 0.08f && !isPose
                && (fn.Contains("glide") || fn.Contains("idle") || fn.Contains("hover")
                    || fn.Contains("loop") || fn.Contains("fly") || fn.Contains("open_idle") || isFrontEndIdle)
                && !isIntoDeploy && !isClosedToOpen && !isOpenToClose && !fn.Contains("close") && !fn.Contains("deploy"))
            {
                int sc = bonus + 40;
                if (fn.Contains("glide_frontend") || fn.Contains("frontend_glide")) sc += 65;
                else if (isFrontEndIdle) sc += 55;
                else if (fn.Contains("_glide_") || fn.EndsWith("_glide") || fn.EndsWith("_idle") || fn.Contains("glider_idle") || fn.Contains("open_idle")) sc += 40;
                if (isLeanOrDir) sc -= 35;
                if (fn.Contains("jitter") || fn.Contains("spinner") || fn.Contains("topspin")) sc -= 55;
                if (fn.Contains("additive") || fn.Contains("_add")) sc -= 50;
                if (sc > bestIdleScore) { bestIdleScore = sc; bestIdle = seq; }
            }

            // Close / Retract (excludes Closed_To_Open; prefers animated close over 1-frame closed pose)
            if (seq.SequenceLength >= 0.02f
                && (isOpenToClose || fn.Contains("close") || fn.Contains("retract") || fn.Contains("fold") || fn.Contains("collapse"))
                && !isClosedToOpen)
            {
                int sc = bonus + 40;
                if (seq.SequenceLength >= 0.15f) sc += 35;
                if (fn.Contains("frontend")) sc += 15;
                if (isOpenToClose || fn.EndsWith("_close")) sc += 25;
                if (fn.Contains("additive") || fn.Contains("_add")) sc -= 40;
                if (sc > bestCloseScore) { bestCloseScore = sc; bestClose = seq; }
            }
        }

        if (Environment.GetEnvironmentVariable("FN_DEBUG_GLIDER") == "1")
        {
            Console.Error.WriteLine($"[GLIDER_DBG] {gliderObj.Name}: animBpDir={animBpDir} scanned={scannedFiles.Count} cands=[{string.Join(", ", candidates.Select(c => $"{c.Seq.Name}({c.Seq.SequenceLength:F2}s)"))}] -> deploy={bestDeploy?.Name} idle={bestIdle?.Name} close={bestClose?.Name}");
        }

        return (bestDeploy, bestIdle, bestClose);
    }

    /// <summary>
    /// Extracts genuine Glider VFX metadata (TrailEffectDefinitions, Bits, and ParachutePrefabClass
    /// Niagara/Cascade sockets, offsets, activation modes, effect archetypes, and color hints)
    /// into glTF extras so the 3D viewer renders authentic deploy bursts and gliding trails for every glider.
    /// </summary>
    private static JsonObject ExtractGliderEffectsMetadata(
        DefaultFileProvider provider,
        UObject gliderObj,
        List<ResolvedMeshPart> parts)
    {
        var effectsArr = new JsonArray();
        var seenKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        var gliderType = "Glider";
        if (gliderObj.TryGetValue(out FName gtName, "GliderType"))
            gliderType = gtName.Text;
        else if (gliderObj.Properties.FirstOrDefault(p => p.Name.Text.Equals("GliderType", StringComparison.OrdinalIgnoreCase))?.Tag?.GenericValue is { } gtObj)
            gliderType = gtObj.ToString() ?? "Glider";

        var primarySkel = parts.FirstOrDefault(p => p.SkeletalMesh is not null)?.SkeletalMesh;
        var boneSet = new HashSet<string>(
            primarySkel?.ReferenceSkeleton?.FinalRefBoneInfo?.Select(b => b.Name.Text) ?? [],
            StringComparer.OrdinalIgnoreCase);

        static string ClassifyGliderVfxArchetype(string effectName, string gliderName)
        {
            var s = (effectName + " " + gliderName).ToLowerInvariant();
            if (s.Contains("lightning") || s.Contains("electric") || s.Contains("thunder") || s.Contains("volt") || s.Contains("shock") || s.Contains("bifrost") || s.Contains("asgard"))
                return "lightning";
            if (s.Contains("fire") || s.Contains("flame") || s.Contains("lava") || s.Contains("magma") || s.Contains("ember") || s.Contains("burn") || s.Contains("phoenix") || s.Contains("jet") || s.Contains("exhaust") || s.Contains("thruster") || s.Contains("rocket"))
                return "fire";
            if (s.Contains("ice") || s.Contains("frost") || s.Contains("snow") || s.Contains("winter") || s.Contains("crystal") || s.Contains("frozen"))
                return "ice";
            if (s.Contains("water") || s.Contains("slurp") || s.Contains("bubble") || s.Contains("splash") || s.Contains("wave") || s.Contains("ocean"))
                return "water";
            if (s.Contains("magic") || s.Contains("sparkle") || s.Contains("star") || s.Contains("galaxy") || s.Contains("cosmic") || s.Contains("nebula") || s.Contains("astral") || s.Contains("infinity") || s.Contains("rainbow"))
                return "magic";
            if (s.Contains("holo") || s.Contains("glitch") || s.Contains("cyber") || s.Contains("neon") || s.Contains("digital") || s.Contains("chroma") || s.Contains("laser"))
                return "hologram";
            if (s.Contains("petal") || s.Contains("leaf") || s.Contains("leaves") || s.Contains("feather") || s.Contains("confetti") || s.Contains("flower") || s.Contains("sakura") || s.Contains("wing"))
                return "confetti";
            if (s.Contains("smoke") || s.Contains("steam") || s.Contains("cloud") || s.Contains("dust") || s.Contains("fog") || s.Contains("mist") || s.Contains("dark") || s.Contains("shadow"))
                return "smoke";
            if (s.Contains("energy") || s.Contains("plasma") || s.Contains("rift") || s.Contains("pulse") || s.Contains("glow") || s.Contains("beam"))
                return "energy";
            return "wind";
        }

        string? TryExtractEffectColorHex(string assetPath)
        {
            if (string.IsNullOrWhiteSpace(assetPath)) return null;
            try
            {
                var norm = NormalizeAssetObjectPath(assetPath);
                if (!provider.TryLoadPackage(norm, out var pkg)) return null;
                foreach (var exp in pkg.GetExports())
                {
                    foreach (var prop in exp.Properties)
                    {
                        var pn = prop.Name.Text.ToLowerInvariant();
                        if (!pn.Contains("color") && !pn.Contains("tint") && !pn.Contains("emissive")) continue;
                        if (prop.Tag?.GenericValue is FLinearColor lc)
                        {
                            float sum = lc.R + lc.G + lc.B;
                            if (sum > 0.12f && !(lc.R > 0.96f && lc.G > 0.96f && lc.B > 0.96f))
                            {
                                float mx = MathF.Max(1f, MathF.Max(lc.R, MathF.Max(lc.G, lc.B)));
                                int r = (int)Math.Clamp(MathF.Pow(Math.Clamp(lc.R / mx, 0f, 1f), 1f / 2.2f) * 255f, 0f, 255f);
                                int g = (int)Math.Clamp(MathF.Pow(Math.Clamp(lc.G / mx, 0f, 1f), 1f / 2.2f) * 255f, 0f, 255f);
                                int b = (int)Math.Clamp(MathF.Pow(Math.Clamp(lc.B / mx, 0f, 1f), 1f / 2.2f) * 255f, 0f, 255f);
                                return $"#{r:X2}{g:X2}{b:X2}";
                            }
                        }
                    }
                }
            }
            catch { }
            return null;
        }

        void AddTrailStruct(FStructFallback fb)
        {
            string socket = "";
            if (fb.TryGetValue(out FName sn1, "AttachSocketName")) socket = sn1.Text;
            else if (fb.TryGetValue(out FName sn2, "SocketName")) socket = sn2.Text;
            else if (fb.TryGetValue(out FName sn3, "BoneName")) socket = sn3.Text;

            string effectPath = "";
            foreach (var ek in new[] { "NiagaraSystem", "Effect", "ParticleSystem", "TrailEffect", "System" })
            {
                if (fb.TryGetValue(out FSoftObjectPath sp, ek) && !string.IsNullOrWhiteSpace(sp.AssetPathName.Text))
                {
                    effectPath = sp.AssetPathName.Text;
                    break;
                }
                if (fb.TryGetValue(out FPackageIndex pi, ek) && !pi.IsNull && pi.ResolvedObject is not null)
                {
                    effectPath = pi.ResolvedObject.GetPathName();
                    break;
                }
            }
            if (string.IsNullOrWhiteSpace(effectPath) && string.IsNullOrWhiteSpace(socket)) return;

            var effectName = string.IsNullOrWhiteSpace(effectPath)
                ? gliderObj.Name
                : Path.GetFileNameWithoutExtension(NormalizeAssetObjectPath(effectPath).Replace('\\', '/'));

            string activation = "always";
            var actProp = fb.Properties.FirstOrDefault(p => p.Name.Text.Contains("Activation", StringComparison.OrdinalIgnoreCase))?.Tag?.GenericValue?.ToString() ?? "";
            if (actProp.Contains("Deploy", StringComparison.OrdinalIgnoreCase) || actProp.Contains("Open", StringComparison.OrdinalIgnoreCase))
                activation = "deploy";
            else if (actProp.Contains("Glide", StringComparison.OrdinalIgnoreCase) || actProp.Contains("Thrust", StringComparison.OrdinalIgnoreCase))
                activation = "glide";

            float ox = 0f, oy = 0f, oz = 0f;
            if (fb.TryGetValue(out FVector locOff, "LocalLocationOffset"))
            {
                // Convert UE cm (X=fwd, Y=right, Z=up) -> glTF meters
                ox = MathF.Round(locOff.X * 0.01f, 3);
                oy = MathF.Round(locOff.Z * 0.01f, 3);
                oz = MathF.Round(locOff.Y * 0.01f, 3);
            }

            float scale = 1f;
            if (fb.TryGetValue(out FVector sclVec, "LocalScale"))
            {
                float avg = (MathF.Abs(sclVec.X) + MathF.Abs(sclVec.Y) + MathF.Abs(sclVec.Z)) / 3f;
                if (avg > 0.05f && avg < 20f) scale = MathF.Round(avg, 2);
            }

            var dedupKey = $"{socket}|{effectName}";
            if (!seenKeys.Add(dedupKey)) return;

            var archetype = ClassifyGliderVfxArchetype(effectName, gliderObj.Name);
            var colorHex = TryExtractEffectColorHex(effectPath);

            effectsArr.Add(new JsonObject
            {
                ["socket"] = socket,
                ["socketExists"] = !string.IsNullOrWhiteSpace(socket) && boneSet.Contains(socket),
                ["effectName"] = effectName,
                ["activation"] = activation,
                ["archetype"] = archetype,
                ["color"] = colorHex,
                ["offset"] = new JsonArray(ox, oy, oz),
                ["scale"] = scale
            });
        }

        // 1. TrailEffectDefinitions on AthenaGliderItemDefinition
        if (gliderObj.TryGetValue(out FStructFallback[] trailDefs, "TrailEffectDefinitions") && trailDefs is not null)
        {
            foreach (var td in trailDefs) AddTrailStruct(td);
        }

        // 2. Legacy TrailEffect / TrailEffect2 / DeployEffect properties
        foreach (var legacyProp in new[] { "TrailEffect", "TrailEffect2", "TrailEffectNiagara", "TrailEffectNiagara2", "DeployEffect" })
        {
            if (gliderObj.TryGetValue(out FSoftObjectPath lsp, legacyProp) && !string.IsNullOrWhiteSpace(lsp.AssetPathName.Text))
            {
                var efName = Path.GetFileNameWithoutExtension(NormalizeAssetObjectPath(lsp.AssetPathName.Text).Replace('\\', '/'));
                if (seenKeys.Add($"|{efName}"))
                {
                    effectsArr.Add(new JsonObject
                    {
                        ["socket"] = "",
                        ["socketExists"] = false,
                        ["effectName"] = efName,
                        ["activation"] = legacyProp.Contains("Deploy", StringComparison.OrdinalIgnoreCase) ? "deploy" : "always",
                        ["archetype"] = ClassifyGliderVfxArchetype(efName, gliderObj.Name),
                        ["color"] = TryExtractEffectColorHex(lsp.AssetPathName.Text),
                        ["offset"] = new JsonArray(0f, 0f, 0f),
                        ["scale"] = 1f
                    });
                }
            }
        }

        return new JsonObject
        {
            ["version"] = 1,
            ["gliderType"] = gliderType,
            ["archetype"] = effectsArr.Count > 0
                ? effectsArr[0]?["archetype"]?.GetValue<string>() ?? ClassifyGliderVfxArchetype("", gliderObj.Name)
                : ClassifyGliderVfxArchetype("", gliderObj.Name),
            ["effects"] = effectsArr
        };
    }

    /// <summary>
    /// Builds ONE self-contained binary `.glb` merging all skeletal/static parts of a cosmetic
    /// onto a unified skeleton hierarchy with per-part MaterialOverrides, VariantMaterials,
    /// VariantMaterialParams, embedded PBR textures, UPoseAsset facial animations, and VFX/eye curves.
    /// </summary>
    private static string? ExportMergedMeshPartsToGlb(
        DefaultFileProvider provider,
        UObject rootObj,
        string cosmeticName,
        List<ResolvedMeshPart> parts,
        VariantApplicationState variantState,
        string outputGlbPath,
        UAnimationAsset? lobbyIdleAnim = null,
        bool isCompanionSkeleton = false,
        UAnimationAsset? companionBasePoseAnim = null,
        UAnimationAsset? companionTailAnim = null,
        UAnimationAsset? companionEmoteAnim = null,
        PoseAssetData? poseAsset = null,
        UAnimationAsset? facialIdleAnim = null,
        List<(string ClipName, UAnimationAsset Anim)>? companionExtraAnims = null,
        JsonObject? gliderEffectsJson = null)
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
        string? dilatedEyeMatName = null;
        byte[]? dilatedEyePngBytes = null;
        Action<string, byte[]> onDilatedEyeBaked = (matName, pngBytes) =>
        {
            dilatedEyeMatName ??= matName;
            dilatedEyePngBytes ??= pngBytes;
        };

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
                        isSkinned: true,
                        onDilatedEyeBaked: isCompanionSkeleton ? onDilatedEyeBaked : null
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

        // Extract facial idle curves (DefaultFaceIdle_Frontend_Add / per-skin FaceIdle) for LobbyIdle blinking & expression
        float facialIdleDur = 0f;
        var facialIdleCurves = facialIdleAnim is not null
            ? ExtractSequenceFloatCurves(facialIdleAnim, out facialIdleDur)
            : null;

        // Embed genuine Fortnite Lobby Idle animation clip directly on the skin or companion skeleton
        // without altering bind/rest poses (so Studio dance retargeting still sees exact rest transforms).
        if (lobbyIdleAnim is not null && sharedBones.Count > 0)
        {
            if (isCompanionSkeleton)
                TryEmbedCompanionIdleAnimation(
                    lobbyIdleAnim,
                    sharedBones,
                    "LobbyIdle",
                    companionBasePoseAnim,
                    companionTailAnim,
                    maxDurationSeconds: 12.0f,
                    poseAsset: poseAsset,
                    fallbackFaceCurves: facialIdleCurves,
                    fallbackFaceLoopDur: facialIdleDur,
                    allowAnimatedAttachBones: false);
            else
                TryEmbedLobbyIdleAnimation(
                    lobbyIdleAnim,
                    sharedBones,
                    "LobbyIdle",
                    poseAsset: poseAsset,
                    fallbackFaceCurves: facialIdleCurves,
                    fallbackFaceLoopDur: facialIdleDur);
        }

        // Embed genuine Companion Emote ("Gesto de compañero") + extra animations (Interact, ReactHappy, ActionExtra)
        // WITH full UPoseAsset facial animations, animated attach_emote_* (e.g. Puss's hat in paws!), VFX, & dilating eyes!
        var sceneExtras = new JsonObject();
        if (isCompanionSkeleton && companionEmoteAnim is not null && sharedBones.Count > 0)
        {
            bool attachWasAnimated = TryEmbedCompanionIdleAnimation(
                companionEmoteAnim,
                sharedBones,
                "CompanionEmote",
                companionBasePoseAnim,
                null,
                maxDurationSeconds: 20.0f,
                poseAsset: poseAsset,
                fallbackFaceCurves: null,
                fallbackFaceLoopDur: 0f,
                allowAnimatedAttachBones: true);

            // Collect Companion Emote Niagara VFX + optional sibling Prop_Emote VFX/props!
            var compVfxMeta = new JsonArray();
            var compPropsMeta = new JsonArray();
            float emoteCurveDur = 0f;
            var emoteCurves = ExtractSequenceFloatCurves(companionEmoteAnim, out emoteCurveDur);
            ExtractCompanionEmoteVfxAndProps(
                provider,
                rootObj,
                companionEmoteAnim,
                attachWasAnimated,
                sharedBones,
                armatureRoot,
                sceneBuilder,
                options,
                session,
                materialFormat,
                materialCache,
                compPropsMeta,
                compVfxMeta,
                MathF.Max(emoteCurveDur, 8.0f));

            if (compVfxMeta.Count > 0 || compPropsMeta.Count > 0)
            {
                sceneExtras["companionEmoteMetadata"] = new JsonObject
                {
                    ["version"] = 2,
                    ["duration"] = MathF.Round(MathF.Max(emoteCurveDur, 8.0f), 3),
                    ["props"] = compPropsMeta,
                    ["vfx"] = compVfxMeta
                };
            }

            // Embed dynamic pupil_size eye-dilation curve + prebaked giant glossy puppy-eye texture (e.g. Puss in Boots!)
            if (dilatedEyePngBytes is { Length: > 0 } && !string.IsNullOrWhiteSpace(dilatedEyeMatName))
            {
                var pupilKv = emoteCurves.FirstOrDefault(kv => kv.Key.Contains("pupil", StringComparison.OrdinalIgnoreCase));
                if (pupilKv.Value is { Count: > 1 })
                {
                    float maxP = pupilKv.Value.Max(k => k.Value);
                    float minP = pupilKv.Value.Min(k => k.Value);
                    if (maxP - minP > 0.02f)
                    {
                        var keyArr = new JsonArray();
                        int kStep = Math.Max(1, pupilKv.Value.Count / 40);
                        for (int ki = 0; ki < pupilKv.Value.Count; ki += kStep)
                        {
                            keyArr.Add(new JsonArray(
                                MathF.Round(pupilKv.Value[ki].Time, 3),
                                MathF.Round(pupilKv.Value[ki].Value, 4)
                            ));
                        }
                        if (pupilKv.Value.Count > 1)
                        {
                            var last = pupilKv.Value[^1];
                            keyArr.Add(new JsonArray(MathF.Round(last.Time, 3), MathF.Round(last.Value, 4)));
                        }
                        sceneExtras["companionEyeAnim"] = new JsonObject
                        {
                            ["materialName"] = dilatedEyeMatName,
                            ["clipName"] = "CompanionEmote",
                            ["minVal"] = MathF.Round(minP, 4),
                            ["maxVal"] = MathF.Round(maxP, 4),
                            ["dilatedPngBase64"] = Convert.ToBase64String(dilatedEyePngBytes),
                            ["keys"] = keyArr
                        };
                    }
                }
            }
        }

        if (isCompanionSkeleton && companionExtraAnims is { Count: > 0 } && sharedBones.Count > 0)
        {
            foreach (var (extraClipName, extraAnim) in companionExtraAnims)
            {
                TryEmbedCompanionIdleAnimation(
                    extraAnim,
                    sharedBones,
                    extraClipName,
                    companionBasePoseAnim,
                    null,
                    maxDurationSeconds: 12.0f,
                    poseAsset: poseAsset,
                    fallbackFaceCurves: null,
                    fallbackFaceLoopDur: 0f,
                    allowAnimatedAttachBones: true);
            }
        }

        if (gliderEffectsJson is not null)
        {
            sceneExtras["gliderEffects"] = gliderEffectsJson;
        }

        // For Skins (non-companion), embed compact per-skin UPoseAsset facial deltas in scene.extras.skinFacePoses
        // so Studio dances evaluate EVERY emote's facial curves with 100% exact per-skin head anatomy!
        if (!isCompanionSkeleton && poseAsset is not null && sharedBones.Count > 0)
        {
            var facePosesJson = BuildSkinFacePosesJson(poseAsset, sharedBones);
            if (facePosesJson is not null)
            {
                sceneExtras["skinFacePoses"] = facePosesJson;
            }
        }

        if (sceneExtras.Count > 0)
        {
            sceneBuilder.Extras = sceneExtras;
        }

        var model = sceneBuilder.ToGltf2();
        model.SaveGLB(outputGlbPath);
        return null;
    }

    private static void CollectSpriteMeshParts(
        DefaultFileProvider provider,
        UObject rootObj,
        string assetPath,
        List<ResolvedMeshPart> parts)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var normAsset = assetPath.Replace('\\', '/');
        var dir = Path.GetDirectoryName(normAsset)?.Replace('\\', '/') ?? "";
        var fileName = Path.GetFileNameWithoutExtension(normAsset);

        // 1) Check sibling BP_SpawnAction_ConfigureSprite_* in the same SpriteDefinitions/<Folder>/ directory
        //    (these Blueprints hold the exact USkeletalMesh + variant UMaterialInterface overrides such as Gold/Galaxy/Holofoil/Candy!)
        var stemNoPrefix = fileName;
        if (stemNoPrefix.StartsWith("ESD_", StringComparison.OrdinalIgnoreCase))
            stemNoPrefix = stemNoPrefix[4..];
        else if (stemNoPrefix.StartsWith("EID_", StringComparison.OrdinalIgnoreCase))
            stemNoPrefix = stemNoPrefix[4..];

        string? exactBpPath = null;
        string? baseBpPath = null;
        if (!string.IsNullOrWhiteSpace(dir))
        {
            foreach (var k in provider.Files.Keys)
            {
                if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                var kn = k.Replace('\\', '/');
                if (!kn.StartsWith(dir + "/", StringComparison.OrdinalIgnoreCase)) continue;
                var fn = Path.GetFileNameWithoutExtension(kn);
                if (!fn.Contains("ConfigureSprite", StringComparison.OrdinalIgnoreCase)) continue;
                if (fn.EndsWith("_" + stemNoPrefix, StringComparison.OrdinalIgnoreCase)
                    || fn.Contains(stemNoPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    exactBpPath = kn[..^7];
                    break;
                }
                if (baseBpPath is null && !fn.Contains("_Variant_", StringComparison.OrdinalIgnoreCase))
                    baseBpPath = kn[..^7];
            }
        }

        var chosenBp = exactBpPath ?? baseBpPath;
        if (!string.IsNullOrWhiteSpace(chosenBp) && provider.TryLoadPackage(chosenBp, out var bpPkg))
        {
            foreach (var exp in bpPkg.GetExports())
            {
                ExtractMeshesFromBlueprint(exp, parts, seen);
                if (parts.Count > 0) break;
            }
        }

        // 2) Fallback: locate Sprite_<FolderOrStem>_Creature.uasset in SpriteLibrary_*/Content/Assets/Meshes/ or Sprites_*/
        if (parts.Count == 0)
        {
            var folderName = Path.GetFileName(dir);
            var baseStem = stemNoPrefix;
            var vIdx = baseStem.IndexOf("_Variant", StringComparison.OrdinalIgnoreCase);
            if (vIdx > 0) baseStem = baseStem[..vIdx];
            var shortStem = baseStem.Replace("Sprite", "", StringComparison.OrdinalIgnoreCase).Trim('_');
            var folderShort = folderName.Replace("Sprite", "", StringComparison.OrdinalIgnoreCase).Trim('_');

            string? bestMeshPkg = null;
            int bestScore = int.MinValue;
            foreach (var k in provider.Files.Keys)
            {
                if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                var kn = k.Replace('\\', '/');
                if (!(kn.Contains("SpriteLibrary_", StringComparison.OrdinalIgnoreCase)
                      || kn.Contains("Sprites_", StringComparison.OrdinalIgnoreCase)))
                    continue;
                if (!kn.Contains("/Meshes/", StringComparison.OrdinalIgnoreCase)) continue;
                var fn = Path.GetFileNameWithoutExtension(kn);
                if (fn.EndsWith("_Skeleton", StringComparison.OrdinalIgnoreCase)
                    || fn.EndsWith("_Physics", StringComparison.OrdinalIgnoreCase)
                    || fn.EndsWith("_AnimBlueprint", StringComparison.OrdinalIgnoreCase))
                    continue;

                int score = 0;
                if (fn.EndsWith("_Creature", StringComparison.OrdinalIgnoreCase)) score += 30;
                if (shortStem.Length >= 3 && fn.Contains(shortStem, StringComparison.OrdinalIgnoreCase)) score += 100;
                if (folderShort.Length >= 3 && fn.Contains(folderShort, StringComparison.OrdinalIgnoreCase)) score += 90;
                if (score > bestScore && score >= 90)
                {
                    bestScore = score;
                    bestMeshPkg = kn[..^7];
                }
            }

            if (bestMeshPkg is not null && provider.TryLoadPackage(bestMeshPkg, out var mPkg))
            {
                var sk = mPkg.GetExports().OfType<USkeletalMesh>().FirstOrDefault();
                if (sk is not null && seen.Add(sk.GetPathName()))
                {
                    parts.Add(new ResolvedMeshPart(sk.Name, "Body", 0, sk, null, new Dictionary<int, UMaterialInterface>(), null));
                }
                else
                {
                    var sm = mPkg.GetExports().OfType<UStaticMesh>().FirstOrDefault();
                    if (sm is not null && seen.Add(sm.GetPathName()))
                    {
                        parts.Add(new ResolvedMeshPart(sm.Name, "Body", 0, null, sm, new Dictionary<int, UMaterialInterface>(), null));
                    }
                }
            }
        }
    }

    private static UAnimationAsset? ResolveSpriteIdleAnimation(
        DefaultFileProvider provider,
        UObject rootObj,
        string assetPath)
    {
        // Prefer genuine Fortnite Sprite Creature idle/celebrate animations
        string[] preferredPatterns =
        {
            "backpack_celebratea_water_sprite_water_creature",
            "idleequiped_sprite_",
            "settle_water_sprite_",
            "backpack_crouch_water_sprite_"
        };
        foreach (var pat in preferredPatterns)
        {
            foreach (var k in provider.Files.Keys)
            {
                if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                var kn = k.Replace('\\', '/').ToLowerInvariant();
                if (!kn.Contains(pat)) continue;
                try
                {
                    if (provider.TryLoadPackage(k[..^7].Replace('\\', '/'), out var pkg))
                    {
                        var anim = pkg.GetExports().OfType<UAnimationAsset>().FirstOrDefault();
                        if (anim is not null) return anim;
                    }
                }
                catch { }
            }
        }
        return null;
    }

    /// <summary>
    /// Resolves a genuine idle/stand animation from a CosmeticCompanionItemDefinition's
    /// `AnimTableAsset` (ProxyTable -> RuntimeValues) so standalone Sidekicks/Companions
    /// animate naturally (breathing, wagging, looking around) instead of freezing in T-pose.
    /// </summary>
    private static UAnimationAsset? ResolveCompanionIdleAnimation(
        DefaultFileProvider provider,
        UObject companionObj,
        out UAnimationAsset? baseStandPoseAnim,
        out UAnimationAsset? tailOverlayAnim)
    {
        baseStandPoseAnim = null;
        tailOverlayAnim = null;
        UAnimationAsset? bestIdle = null;
        int bestScore = -1;
        UAnimationAsset? standPoseAnim = null;
        int bestBasePoseScore = -1;

        static bool IsGoodStandingAdditive(string lower)
        {
            return lower.Contains("stand_lp_add")
                || lower.Contains("loco_stand_lp_add")
                || lower.Contains("breathing_add")
                || lower.Contains("breath_add")
                || lower.EndsWith("_breathing");
        }

        void ConsiderAnim(UAnimationAsset? anim)
        {
            if (anim is null) return;
            // Only sequences & montages can be sampled by ConvertAnimsResilient (skip BlendSpaces)
            if (anim is not UAnimSequence && anim is not UAnimMontage) return;
            var n = anim.Name.ToLowerInvariant();
            bool goodAdd = IsGoodStandingAdditive(n);

            if ((n.Contains("_add") || n.Contains("additive")) && !goodAdd)
                return;
            if (n.Contains("hit") || n.Contains("fall") || n.Contains("jump") || n.Contains("land")
                || n.Contains("swim") || n.Contains("glide") || n.Contains("skydive")
                || n.Contains("turn") || n.Contains("start") || n.Contains("stop")
                || n.Contains("trans") || n.Contains("walk") || n.Contains("run")
                || n.Contains("sprint") || n.Contains("jog") || n.Contains("dash"))
                return;

            // Track best non-additive calm standing base pose for composing cooked AAT_LocalSpaceBase additives
            bool isRawAdditiveAsset = anim is UAnimSequence us && us.AdditiveAnimType != EAdditiveAnimationType.AAT_None;
            if (!isRawAdditiveAsset && !n.Contains("_add") && !n.Contains("angry") && !n.Contains("worried") && !n.Contains("bored") && !n.Contains("sit"))
            {
                int bpScore = -1;
                if (n.Contains("cor_stand_pose") || n.EndsWith("_stand_pose")) bpScore = 100;
                else if (n.EndsWith("_pose_idle")) bpScore = 95;
                else if (n.Contains("cor_base_pose") || n.EndsWith("_base_pose")) bpScore = 80;
                if (bpScore > bestBasePoseScore)
                {
                    bestBasePoseScore = bpScore;
                    standPoseAnim = anim;
                }
            }

            int score = 0;
            if ((n.Contains("frontend") || n.Contains("lobby")) && n.Contains("idle")) score = 155;
            else if (n.Contains("cor_idle_lp") || n.Contains("idle_stand") || n.Contains("stand_idle") || n.Contains("neutral_idle")) score = 150;
            else if (n.Contains("stand_lp_add") || n.Contains("loco_stand_lp_add")) score = 142;
            else if (n.Contains("breathing_add") || n.Contains("breath_add") || n.EndsWith("_breathing")) score = 136;
            else if (n.Contains("idle_loop") || n.Contains("idle_base") || n.EndsWith("_idle_m") || n.EndsWith("_idle_lp")) score = 115;
            else if (n.Contains("lookcalm") || n.Contains("look_calm")) score = 108;
            else if (n.EndsWith("_pose_idle") || n.Contains("cor_stand_pose") || n.EndsWith("_stand_pose")) score = 100;
            else if (n.EndsWith("_idle")) score = 95;
            else if (n.Contains("cor_base_pose") || n.EndsWith("_base_pose")) score = 90;
            else if (n.Contains("idle") && !n.Contains("fidget") && !n.Contains("react") && !n.Contains("sleep") && !n.Contains("sit")) score = 85;
            else if (n.Contains("idle")) score = 70;
            else if (n.Contains("stand") || n.Contains("breath")) score = 60;
            else if (n.Contains("sit")) score = 35;
            else score = 10;

            // Prefer calm/neutral/happy living loops over angry/scared/sad/react/worried poses
            if (n.Contains("neutral") || n.Contains("default") || n.Contains("relaxed") || n.Contains("happy") || n.Contains("normal"))
                score += 15;
            if (n.Contains("angry") || n.Contains("mad") || n.Contains("sad") || n.Contains("scared") || n.Contains("fear")
                || n.Contains("worried") || n.Contains("bored") || n.Contains("hurt") || n.Contains("sleep")
                || n.Contains("tired") || n.Contains("crouch") || n.Contains("react"))
                score -= 55;

            if (anim is UAnimSequence) score += 5;

            if (score > bestScore)
            {
                bestScore = score;
                bestIdle = anim;
            }
        }

        void TryLoadAnimRef(string rawName, Func<UAnimationAsset?> loader)
        {
            var lp = rawName.ToLowerInvariant();
            if (lp.Contains("blendspace") || lp.Contains("bs_"))
                return;
            bool goodAdd = IsGoodStandingAdditive(lp);
            if ((lp.Contains("_add") || lp.Contains("additive")) && !goodAdd)
                return;
            if (goodAdd || lp.Contains("idle") || lp.Contains("lobby") || lp.Contains("frontend") || lp.Contains("stand") || lp.Contains("pose") || lp.Contains("lookcalm") || bestScore < 40)
            {
                try { ConsiderAnim(loader()); } catch { }
            }
        }

        void ScanValue(object? val, int depth)
        {
            if (val is null || depth > 16) return;

            if (val is FSoftObjectPath sp && !string.IsNullOrWhiteSpace(sp.AssetPathName.Text))
            {
                TryLoadAnimRef(sp.AssetPathName.Text, () => sp.TryLoad<UAnimationAsset>(out var a) ? a : null);
            }
            else if (val is FPackageIndex pkg && !pkg.IsNull)
            {
                TryLoadAnimRef(pkg.Name, () => pkg.TryLoad<UAnimationAsset>(out var a) ? a : null);
            }
            else if (val is FScriptStruct st)
            {
                ScanValue(st.StructType, depth + 1);
            }
            else if (val is FInstancedStruct inst)
            {
                ScanValue(inst.NonConstStruct, depth + 1);
            }
            else if (val is FStructFallback fb)
            {
                ScanProps(fb.Properties, depth + 1);
            }
            else if (val is UScriptArray arr)
            {
                foreach (var elem in arr.Properties)
                {
                    ScanValue(elem.GenericValue, depth + 1);
                }
            }
        }

        void ScanProps(IReadOnlyList<FPropertyTag>? props, int depth)
        {
            if (props is null || depth > 16) return;
            foreach (var p in props)
            {
                ScanValue(p.Tag?.GenericValue, depth + 1);
            }
        }

        if (TryLoadReferencedObject<UObject>(companionObj, "AnimTableAsset", out var animTable) && animTable is not null)
        {
            ScanProps(animTable.Properties, 0);
        }
        if (bestIdle is null && TryLoadReferencedObject<UObject>(companionObj, "ReactionChooserProxy", out var reactTable) && reactTable is not null)
        {
            ScanProps(reactTable.Properties, 0);
        }

        // If bestIdle is a static 2-frame Stand_Pose / Base_Pose, automatically discover its sibling
        // multi-frame breathing/standing loop (*_COR_Stand_Lp_ADD or *_COR_Breathing_ADD) in the same folder!
        var seedForSibling = bestIdle ?? standPoseAnim;
        if (seedForSibling is not null)
        {
            var seedPath = NormalizeAssetObjectPath(seedForSibling.GetPathName());
            int lastSlash = seedPath.LastIndexOf('/');
            if (lastSlash > 0)
            {
                var folder = seedPath[..lastSlash];
                var seedName = seedForSibling.Name;
                int corIdx = seedName.IndexOf("_COR_", StringComparison.OrdinalIgnoreCase);
                string prefix = corIdx > 0 ? seedName[..corIdx] : seedName.Split('_')[0];

                if (bestScore < 130)
                {
                    foreach (var suffix in new[]
                    {
                        "_COR_Stand_Lp_ADD",
                        "_COR_Loco_Stand_Lp_ADD",
                        "_COR_Breathing_ADD",
                        "_Breathing",
                        "_COR_Idle_Lp"
                    })
                    {
                        var sibPath = $"{folder}/{prefix}{suffix}";
                        var loaded = LoadRequestedObject(provider, sibPath);
                        if (loaded is UAnimationAsset sibAnim)
                        {
                            bestIdle = sibAnim;
                            bestScore = 138;
                            break;
                        }
                    }
                    // Also check parent/sibling Animation/Core folder if seed lived in Actions/ or Re-acts/
                    if (bestScore < 130)
                    {
                        int animIdx = seedPath.IndexOf("/Animation/", StringComparison.OrdinalIgnoreCase);
                        if (animIdx > 0)
                        {
                            var animRoot = seedPath[..(animIdx + "/Animation".Length)];
                            foreach (var rel in new[]
                            {
                                $"{animRoot}/Core/{prefix}_COR_Breathing_ADD",
                                $"{animRoot}/Core/{prefix}_Breathing",
                                $"{animRoot}/{prefix}_Breathing",
                                $"{animRoot}/Actions/{prefix}_Breathing",
                                $"{animRoot}/Core/{prefix}_COR_Stand_Lp_ADD"
                            })
                            {
                                var loaded = LoadRequestedObject(provider, rel);
                                if (loaded is UAnimationAsset sibAnim)
                                {
                                    bestIdle = sibAnim;
                                    bestScore = 138;
                                    break;
                                }
                            }
                        }
                    }
                }

                // Also discover sibling non-additive Stand_Pose / Pose_Idle if not yet found
                if (standPoseAnim is null)
                {
                    foreach (var baseSuffix in new[] { "_COR_Stand_Pose", "_COR_Loco_Stand_Pose", "_Pose_Idle", "_COR_Base_Pose" })
                    {
                        var loadedBase = LoadRequestedObject(provider, $"{folder}/{prefix}{baseSuffix}");
                        if (loadedBase is UAnimationAsset bAnim)
                        {
                            standPoseAnim = bAnim;
                            break;
                        }
                    }
                }

                // Also discover gentle tail-wag overlay for quadrupeds (*_COR_Tail_Mild_ADD)
                if (bestIdle is not null && bestIdle.Name.Contains("Breathing", StringComparison.OrdinalIgnoreCase))
                {
                    foreach (var tailSuffix in new[] { "_COR_Tail_Mild_ADD", "_COR_Tail_Bold_ADD" })
                    {
                        var tailPath = $"{folder}/{prefix}{tailSuffix}";
                        var loadedTail = LoadRequestedObject(provider, tailPath);
                        if (loadedTail is UAnimationAsset tAnim)
                        {
                            tailOverlayAnim = tAnim;
                            break;
                        }
                    }
                }
            }
        }

        baseStandPoseAnim = standPoseAnim;
        return bestIdle;
    }

    /// <summary>
    /// Resolves the genuine Fortnite Companion Emote ("Gesto de compañero") animation for a
    /// CosmeticCompanionItemDefinition by inspecting:
    /// 1) FortCosmeticContextualAnimSceneEmoteVariant -> ContextualAnimSceneEmoteOptions -> CAS_*_Emote
    ///    (honoring any requested Emote variant tag when a companion has multiple emotes, e.g. BDX Droid).
    /// 2) InteractionSceneAsset (CAS_*_Interact) fallback.
    /// 3) Direct pak scan inside CosmeticCompanions/Content/Assets/*/<Stem>/Animation/*Emote*.
    /// Strictly excludes human PlayerSync (*_PlayerSync_CMM / *_CMM / *_CMF), Prop, and Juno/Minifig clips.
    /// </summary>
    private static UAnimationAsset? ResolveCompanionEmoteAnimation(
        DefaultFileProvider provider,
        UObject companionObj,
        List<string>? requestedVariantTags = null)
    {
        var stem = ExtractCosmeticStem(companionObj.Name);
        var stemLower = stem.ToLowerInvariant();
        UAnimationAsset? bestEmote = null;
        int bestScore = -1;

        static bool IsExcludedCompanionEmotePath(string lower)
        {
            return lower.Contains("playersync")
                || lower.Contains("_cmm") || lower.Contains("_cmf")
                || lower.Contains("minifig") || lower.Contains("juno")
                || lower.Contains("_prop_") || lower.EndsWith("_prop")
                || lower.Contains("prop_emote")
                || lower.Contains("blendspace") || lower.Contains("bs_")
                || lower.Contains("_player_") || lower.EndsWith("_player")
                || lower.Contains("mannequin")
                || lower.Contains("_face_") || lower.Contains("_facial");
        }

        void ConsiderEmoteAnim(UAnimationAsset? anim, int bonus = 0)
        {
            if (anim is null) return;
            if (anim is not UAnimSequence && anim is not UAnimMontage) return;
            var pathLower = anim.GetPathName().ToLowerInvariant();
            var nameLower = anim.Name.ToLowerInvariant();
            if (IsExcludedCompanionEmotePath(pathLower) || IsExcludedCompanionEmotePath(nameLower))
                return;
            if (nameLower.Contains("_add") || nameLower.Contains("additive"))
                return;

            int score = bonus;
            if (!string.IsNullOrEmpty(stemLower) && (nameLower.Contains(stemLower) || pathLower.Contains("/" + stemLower + "/")))
                score += 100;
            if (pathLower.Contains("/cosmeticcompanions/"))
                score += 40;
            if (nameLower.Contains("emote_fe") || nameLower.EndsWith("_emote_fe"))
                score += 95;
            else if (nameLower.Contains("emote_retargeted"))
                score += 90;
            else if (nameLower.EndsWith("_emote") || nameLower.EndsWith("_emote_m") || nameLower.EndsWith("_emote_montage"))
                score += 88;
            else if (nameLower.Contains("emote"))
                score += 78;
            else if (nameLower.Contains("interact"))
                score += 45;
            else if (nameLower.Contains("react_happy") || nameLower.Contains("react_excited") || nameLower.Contains("celebrate"))
                score += 35;
            else
                score += 15;

            if (anim is UAnimSequence) score += 6; // Prefer direct sequence when both sequence and montage wrapper exist

            if (score > bestScore)
            {
                bestScore = score;
                bestEmote = anim;
            }
        }

        void ScanCasValue(object? val, int depth, int roleBonus)
        {
            if (val is null || depth > 14) return;

            if (val is FSoftObjectPath sp && !string.IsNullOrWhiteSpace(sp.AssetPathName.Text))
            {
                var lp = sp.AssetPathName.Text.ToLowerInvariant();
                if (!IsExcludedCompanionEmotePath(lp) && (lp.Contains("anim") || lp.Contains("emote") || lp.Contains("interact") || lp.Contains("cas_") || lp.Contains(stemLower)))
                {
                    try
                    {
                        if (sp.TryLoad<UAnimationAsset>(out var a) && a is not null)
                            ConsiderEmoteAnim(a, roleBonus);
                    }
                    catch { }
                }
            }
            else if (val is FPackageIndex pkg && !pkg.IsNull)
            {
                var lp = (pkg.Name ?? "").ToLowerInvariant();
                if (!IsExcludedCompanionEmotePath(lp))
                {
                    try
                    {
                        if (pkg.TryLoad<UAnimationAsset>(out var a) && a is not null)
                            ConsiderEmoteAnim(a, roleBonus);
                    }
                    catch { }
                }
            }
            else if (val is FScriptStruct st)
            {
                ScanCasValue(st.StructType, depth + 1, roleBonus);
            }
            else if (val is FInstancedStruct inst)
            {
                ScanCasValue(inst.NonConstStruct, depth + 1, roleBonus);
            }
            else if (val is FStructFallback fb)
            {
                // Detect track Role ("Companion" / "Pet" / "Mimosa" vs "Player" / "Initiator" / "Prop")
                int nextBonus = roleBonus;
                foreach (var p in fb.Properties)
                {
                    var pn = p.Name.Text ?? "";
                    if (pn.Equals("Role", StringComparison.OrdinalIgnoreCase)
                        || pn.Equals("RoleName", StringComparison.OrdinalIgnoreCase))
                    {
                        var rv = (p.Tag?.GenericValue?.ToString() ?? "").ToLowerInvariant();
                        if (rv.Contains("player") || rv.Contains("initiator") || rv.Contains("prop") || rv.Contains("interactor"))
                            return; // Skip human player / prop track inside CAS!
                        if (rv.Contains("companion") || rv.Contains("pet") || rv.Contains("mimosa") || rv.Contains("sidekick"))
                            nextBonus += 60;
                    }
                }
                foreach (var p in fb.Properties)
                {
                    ScanCasValue(p.Tag?.GenericValue, depth + 1, nextBonus);
                }
            }
            else if (val is UScriptArray arr)
            {
                foreach (var elem in arr.Properties)
                    ScanCasValue(elem.GenericValue, depth + 1, roleBonus);
            }
            else if (val is FStructFallback[] fbArr)
            {
                foreach (var item in fbArr)
                    ScanCasValue(item, depth + 1, roleBonus);
            }
        }

        // Collect requested Emote variant tags (if user clicked a specific Gesto de compañero option)
        var requestedEmoteTags = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (requestedVariantTags is not null)
        {
            foreach (var rawTag in requestedVariantTags)
            {
                var trimmed = rawTag.Trim();
                if (string.IsNullOrEmpty(trimmed)) continue;
                var shortT = trimmed.Contains(':') ? trimmed[(trimmed.IndexOf(':') + 1)..] : trimmed;
                requestedEmoteTags.Add(shortT);
                requestedEmoteTags.Add(trimmed);
            }
        }

        // 1. Inspect FortCosmeticContextualAnimSceneEmoteVariant inside ItemVariants
        var casEmoteAssets = new List<(UObject CasObj, int Priority)>();
        foreach (var varObj in LoadObjectArray(companionObj, "ItemVariants"))
        {
            foreach (var optProp in new[] { "ContextualAnimSceneEmoteOptions", "EmoteOptions", "PartOptions", "GenericTagOptions" })
            {
                if (!varObj.TryGetValue(out FStructFallback[] optArr, optProp) || optArr is null || optArr.Length == 0)
                    continue;

                foreach (var opt in optArr)
                {
                    var optTag = ReadGameplayTagFromStruct(opt, "CustomizationVariantTag");
                    var shortTag = ShortTagSuffix(optTag) ?? "";
                    bool isRequested = !string.IsNullOrEmpty(shortTag) && requestedEmoteTags.Contains(shortTag);
                    bool isDef = false;
                    opt.TryGetValue(out isDef, "bIsDefault");

                    foreach (var casProp in new[] { "ContextualAnimSceneEmote", "ContextualAnimSceneAsset", "EmoteSceneAsset", "EmoteMontage" })
                    {
                        UObject? loaded = null;
                        if (opt.TryGetValue(out FSoftObjectPath softC, casProp) && !string.IsNullOrWhiteSpace(softC.AssetPathName.Text))
                        {
                            try { softC.TryLoad(out loaded); } catch { }
                        }
                        else if (opt.TryGetValue(out FPackageIndex pkgC, casProp) && !pkgC.IsNull)
                        {
                            try { pkgC.TryLoad(out loaded); } catch { }
                        }
                        if (loaded is UAnimationAsset directAnim)
                        {
                            ConsiderEmoteAnim(directAnim, isRequested ? 200 : isDef ? 80 : 40);
                        }
                        else if (loaded is not null)
                        {
                            casEmoteAssets.Add((loaded, isRequested ? 200 : isDef ? 80 : 40));
                        }
                    }
                }
            }
        }

        foreach (var (casObj, prio) in casEmoteAssets.OrderByDescending(x => x.Priority))
        {
            foreach (var p in casObj.Properties)
                ScanCasValue(p.Tag?.GenericValue, 0, prio);
            if (bestScore >= 200) break;
        }

        // 2. Direct pak scan inside CosmeticCompanions/Content/Assets/**/<Stem>/Animation/*Emote*
        if (bestScore < 160 && !string.IsNullOrWhiteSpace(stem) && stem.Length >= 3)
        {
            var animCandidates = new List<(string PkgPath, int Score)>();
            foreach (var key in provider.Files.Keys)
            {
                if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                var norm = key.Replace('\\', '/');
                var lower = norm.ToLowerInvariant();
                if (!lower.Contains("cosmeticcompanions/content/")) continue;
                if (!lower.Contains("/animation/") && !lower.Contains("/animations/")) continue;
                if (IsExcludedCompanionEmotePath(lower)) continue;
                if (lower.Contains("_add.uasset") || lower.Contains("additive")) continue;

                var fname = Path.GetFileNameWithoutExtension(lower);
                bool matchesStem = lower.Contains("/" + stemLower + "/")
                    || fname.StartsWith(stemLower + "_")
                    || fname.Contains("_" + stemLower + "_");
                if (!matchesStem) continue;

                int s = -1;
                if (fname.Contains("emote_fe")) s = 260;
                else if (fname.Contains("emote_retargeted")) s = 250;
                else if (fname.EndsWith("_emote") || fname.EndsWith("_emote_m") || fname.EndsWith("_emote_montage")) s = 245;
                else if (fname.Contains("_emote")) s = 220;
                else if (fname.Contains("_interact") && !fname.Contains("_end") && !fname.Contains("_out")) s = 140;
                else if (fname.Contains("react_happy") || fname.Contains("react_excited") || fname.Contains("celebrate")) s = 110;
                if (s > 0)
                {
                    animCandidates.Add((norm[..^7], s));
                }
            }

            foreach (var (pkgPath, sc) in animCandidates.OrderByDescending(x => x.Score).Take(6))
            {
                if (provider.TryLoadPackageObject(pkgPath, out var obj) && obj is UAnimationAsset a)
                {
                    ConsiderEmoteAnim(a, sc >= 200 ? 60 : 0);
                    if (bestScore >= 240) break;
                }
            }
        }

        // 3. InteractionSceneAsset fallback (CAS_*_Interact) if pet has no emote clip
        if (bestEmote is null && TryLoadReferencedObject<UObject>(companionObj, "InteractionSceneAsset", out var interactCas) && interactCas is not null)
        {
            foreach (var p in interactCas.Properties)
                ScanCasValue(p.Tag?.GenericValue, 0, 10);
        }

        return bestEmote;
    }

    private static bool IsBlockedCompanionIdleBoneName(string boneName)
    {
        if (string.IsNullOrWhiteSpace(boneName)) return true;
        var lower = boneName.Trim().ToLowerInvariant();
        if (lower == "root"
            || lower == "attach"
            || lower.StartsWith("attach_emote")
            || lower.StartsWith("ik_")
            || lower.StartsWith("vb ")
            || lower.StartsWith("weapon")
            || lower.StartsWith("prop_")
            || lower.StartsWith("camera")
            || lower.Contains("center_of_mass"))
            return true;
        return IsBlockedEmoteAnimBoneName(boneName);
    }

    private static bool TryEmbedCompanionIdleAnimation(
        UAnimationAsset idleAnim,
        Dictionary<string, NodeBuilder> sharedBones,
        string clipName,
        UAnimationAsset? baseStandPoseAnim = null,
        UAnimationAsset? tailOverlayAnim = null,
        float maxDurationSeconds = 12.0f,
        PoseAssetData? poseAsset = null,
        Dictionary<string, List<(float Time, float Value)>>? fallbackFaceCurves = null,
        float fallbackFaceLoopDur = 0f,
        bool allowAnimatedAttachBones = false)
    {
        bool anyAttachAnimated = false;
        try
        {
            var (animSet, _) = ConvertAnimsResilient(idleAnim);
            if (animSet.Sequences.Count == 0) return false;

            // For non-additive multi-segment UAnimMontages (such as CompanionEmotes with Intro + Loop + Outro),
            // preserve every segment in chronological order; for single sequences, sample that sequence directly.
            var validSeqs = animSet.Sequences
                .Where(s => s.NumFrames > 0 && s.Tracks.Count > 0)
                .OrderBy(s => s.StartPos)
                .ToList();
            if (validSeqs.Count == 0) return false;

            var seq = validSeqs.OrderByDescending(s => s.NumFrames).First();
            bool multiSegmentMontage = idleAnim is UAnimMontage
                && validSeqs.Count > 1
                && validSeqs.All(s => !s._hasAdditiveTracks);

            // Detect whether this sequence is a cooked raw additive loop (AAT_LocalSpaceBase with stripped RefPoseSeq)
            // so we compose its local-space deltas onto baseStandPoseAnim (*_COR_Stand_Pose) instead of writing raw
            // additive identity quaternions directly as absolute bone orientations!
            bool isRawAdditive = !multiSegmentMontage && (seq._hasAdditiveTracks
                || (idleAnim is UAnimSequence uSeq
                    && uSeq.AdditiveAnimType != EAdditiveAnimationType.AAT_None
                    && !uSeq.IsValidAdditive()));

            var refSkel = animSet.Skeleton.ReferenceSkeleton;
            var boneInfos = refSkel.FinalRefBoneInfo;
            var bonePoses = refSkel.FinalRefBonePose;
            int boneCount = Math.Min(Math.Min(boneInfos.Length, bonePoses.Length), seq.Tracks.Count);
            if (boneCount == 0) return false;

            // Extract sequence's own facial FloatCurves (e.g. MarlinYeast_Emote 36 curves, DiaryFlash_Emote_FE 43 curves, HiFive 68 curves!)
            var seqFloatCurves = ExtractSequenceFloatCurves(idleAnim, out _);
            bool seqHasBlinkOrFaceCurves = seqFloatCurves.Any(kv =>
                kv.Key.Contains("blink", StringComparison.OrdinalIgnoreCase)
                && kv.Value.Count > 0
                && kv.Value.Max(k => MathF.Abs(k.Value)) > 0.15f);

            // If this is LobbyIdle and the sequence lacks facial blinking curves, overlay DefaultFaceIdle_Frontend_Add!
            bool useFallbackFace = !seqHasBlinkOrFaceCurves && fallbackFaceCurves is { Count: > 0 } && poseAsset is not null;
            var activeFaceCurves = useFallbackFace ? fallbackFaceCurves! : seqFloatCurves;
            float activeFaceLoopDur = useFallbackFace ? fallbackFaceLoopDur : 0f;

            // Extract calm standing base pose (frame 0 of *_COR_Stand_Pose / *_Pose_Idle) when composing raw additives
            var standBaseRot = new Dictionary<string, FQuat>(StringComparer.OrdinalIgnoreCase);
            var standBasePos = new Dictionary<string, FVector>(StringComparer.OrdinalIgnoreCase);
            if ((isRawAdditive || tailOverlayAnim is not null) && baseStandPoseAnim is not null)
            {
                try
                {
                    var (baseSet, _) = ConvertAnimsResilient(baseStandPoseAnim);
                    var baseSeq = baseSet.Sequences.FirstOrDefault(s => s.NumFrames > 0 && s.Tracks.Count > 0);
                    if (baseSeq is not null && !baseSeq._hasAdditiveTracks)
                    {
                        var bSkel = baseSet.Skeleton.ReferenceSkeleton;
                        int bCnt = Math.Min(Math.Min(bSkel.FinalRefBoneInfo.Length, bSkel.FinalRefBonePose.Length), baseSeq.Tracks.Count);
                        for (int bi = 0; bi < bCnt; bi++)
                        {
                            var tr = baseSeq.Tracks[bi];
                            if (!tr.HasKeys()) continue;
                            var bName = bSkel.FinalRefBoneInfo[bi].Name.Text;
                            var bp = bSkel.FinalRefBonePose[bi];
                            var q = bp.Rotation;
                            var p = bp.Translation;
                            var s = bp.Scale3D;
                            tr.GetBoneTransform(0, baseSeq.NumFrames, ref q, ref p, ref s);
                            if (tr.KeyQuat.Length > 0) standBaseRot[bName] = q;
                            if (tr.KeyPos.Length > 0) standBasePos[bName] = p;
                        }
                    }
                }
                catch { }
            }

            var bonesCI = new Dictionary<string, NodeBuilder>(StringComparer.OrdinalIgnoreCase);
            foreach (var kv in sharedBones)
            {
                bonesCI.TryAdd(kv.Key, kv.Value);
            }

            // Guard: for extra secondary clips (Interact / ReactHappy / ActionExtra), verify the animation's
            // skeleton genuinely matches this companion (>= 16 overlapping bones) before emitting a clip!
            if (!clipName.Equals("LobbyIdle", StringComparison.OrdinalIgnoreCase)
                && !clipName.Equals("CompanionEmote", StringComparison.OrdinalIgnoreCase))
            {
                int matchedOverlap = 0;
                for (int i = 0; i < boneCount; i++)
                {
                    if (bonesCI.ContainsKey(boneInfos[i].Name.Text)) matchedOverlap++;
                }
                if (matchedOverlap < 16) return false;
            }

            // Precompute source world-space rest rotations so every bone uses world-aligned delta retargeting
            var srcWorldRest = new Quaternion[boneCount];
            for (int i = 0; i < boneCount; i++)
            {
                var localR = ToGltfQuaternion(bonePoses[i].Rotation);
                int pi = boneInfos[i].ParentIndex;
                srcWorldRest[i] = (pi >= 0 && pi < i)
                    ? Quaternion.Normalize(srcWorldRest[pi] * localR)
                    : localR;
            }

            // Compute hip height ratio so companions stay accurately grounded on the pedestal
            float hipScale = 1.0f;
            for (int i = 0; i < boneCount; i++)
            {
                var bn = boneInfos[i].Name.Text;
                if (bn.Equals("pelvis", StringComparison.OrdinalIgnoreCase)
                    || bn.Equals("hips", StringComparison.OrdinalIgnoreCase)
                    || bn.Equals("cog", StringComparison.OrdinalIgnoreCase)
                    || bn.Equals("body_01", StringComparison.OrdinalIgnoreCase))
                {
                    var srcPos = (Vector3)Gltf.SwapYZ(bonePoses[i].Translation * UnitScale);
                    if (srcPos.Y > 0.05f && bonesCI.TryGetValue(bn, out var tgtHip))
                    {
                        float tgtY = tgtHip.LocalTransform.Translation.Y;
                        if (tgtY > 0.05f)
                        {
                            hipScale = Math.Clamp(tgtY / srcPos.Y, 0.45f, 1.85f);
                        }
                    }
                    break;
                }
            }

            float fps = seq.FramesPerSecond > 1.0f ? seq.FramesPerSecond : 30.0f;
            int numFrames = Math.Max(1, seq.NumFrames);
            float baseClipDur = MathF.Min(seq.AnimEndTime > 0.1f ? seq.AnimEndTime : numFrames / fps, maxDurationSeconds);
            int step = Math.Max(1, (int)MathF.Round(fps / 15.0f));

            // Build timeline sample table: supports single-sequence loops, extended LobbyIdle facial blink loops,
            // AND multi-segment CompanionEmote montages!
            var sampleFrames = new List<(CAnimSequence Seq, int Frame, float TimeSec)>();
            if (multiSegmentMontage)
            {
                float cursor = 0f;
                foreach (var seg in validSeqs)
                {
                    float sFps = seg.FramesPerSecond > 1.0f ? seg.FramesPerSecond : 30.0f;
                    int sFrames = Math.Max(1, seg.NumFrames);
                    float segLen = seg.AnimEndTime > 0.02f ? seg.AnimEndTime : sFrames / sFps;
                    float segStart = seg.StartPos > cursor ? seg.StartPos : cursor;
                    int sStep = Math.Max(1, (int)MathF.Round(sFps / 15.0f));
                    for (int f = 0; f < sFrames; f += sStep)
                    {
                        float localSec = f / sFps;
                        if (localSec > segLen + 0.001f) break;
                        float tSec = segStart + localSec;
                        if (tSec > maxDurationSeconds + 0.001f) break;
                        if (sampleFrames.Count == 0 || tSec > sampleFrames[^1].TimeSec + 0.001f)
                            sampleFrames.Add((seg, f, tSec));
                    }
                    cursor = segStart + segLen;
                    if (cursor >= maxDurationSeconds) break;
                }
            }
            else if (useFallbackFace && fallbackFaceLoopDur > baseClipDur + 0.5f && baseClipDur >= 0.4f)
            {
                // Repeat the short breathing loop smoothly to match a full natural blink cycle (~4.27s)!
                int repeats = Math.Clamp((int)MathF.Ceiling(fallbackFaceLoopDur / baseClipDur), 1, 6);
                float totalDur = MathF.Min(baseClipDur * repeats, MathF.Min(maxDurationSeconds, 6.5f));
                float dt = MathF.Max(1f / 15f, step / fps);
                for (float t = 0f; t <= totalDur + 0.001f; t += dt)
                {
                    float localT = t % baseClipDur;
                    int f = Math.Clamp((int)MathF.Round(localT * fps), 0, numFrames - 1);
                    sampleFrames.Add((seq, f, t));
                }
            }
            else
            {
                for (int f = 0; f < numFrames; f += step)
                {
                    float tSec = f / fps;
                    if (tSec > baseClipDur + 0.001f) break;
                    sampleFrames.Add((seq, f, tSec));
                }
            }
            if (sampleFrames.Count == 0) sampleFrames.Add((seq, 0, 0f));

            // Pre-evaluate UPoseAsset facial deltas for every sample frame!
            Dictionary<string, (FQuat DeltaRot, FVector DeltaPos)>[]? poseDeltasPerFrame = null;
            var poseDrivenBones = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (poseAsset is not null && activeFaceCurves.Count > 0)
            {
                poseDeltasPerFrame = new Dictionary<string, (FQuat DeltaRot, FVector DeltaPos)>[sampleFrames.Count];
                for (int si = 0; si < sampleFrames.Count; si++)
                {
                    var dMap = EvaluatePoseAssetAtTime(poseAsset, activeFaceCurves, sampleFrames[si].TimeSec, activeFaceLoopDur);
                    poseDeltasPerFrame[si] = dMap;
                    foreach (var k in dMap.Keys) poseDrivenBones.Add(k);
                }
            }

            // Detect which attach / attach_emote_* bones are GENUINELY animated in this clip (e.g. Puss in Boots
            // taking his hat off into his paws during CompanionEmote: 177.8 deg rotation + 39.4 cm translation!).
            var animatedAttachBoneNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (allowAnimatedAttachBones)
            {
                for (int b = 0; b < boneCount; b++)
                {
                    var bn = boneInfos[b].Name.Text;
                    if (!bn.Equals("attach", StringComparison.OrdinalIgnoreCase)
                        && !bn.StartsWith("attach_emote", StringComparison.OrdinalIgnoreCase))
                        continue;
                    var tr = seq.Tracks[b];
                    if (!tr.HasKeys()) continue;
                    var bp = bonePoses[b];
                    var q0 = bp.Rotation; var p0 = bp.Translation; var s0 = bp.Scale3D;
                    tr.GetBoneTransform(0, numFrames, ref q0, ref p0, ref s0);
                    float maxDeg = 0f, maxCm = 0f;
                    int probeStep = Math.Max(1, numFrames / 14);
                    for (int fi = 0; fi < numFrames; fi += probeStep)
                    {
                        var q = bp.Rotation; var p = bp.Translation; var s = bp.Scale3D;
                        tr.GetBoneTransform(fi, numFrames, ref q, ref p, ref s);
                        float dot = MathF.Abs(q.X * q0.X + q.Y * q0.Y + q.Z * q0.Z + q.W * q0.W);
                        float deg = 2f * MathF.Acos(Math.Clamp(dot, 0f, 1f)) * 180f / MathF.PI;
                        if (deg > maxDeg) maxDeg = deg;
                        float dx = p.X - p0.X, dy = p.Y - p0.Y, dz = p.Z - p0.Z;
                        float cm = MathF.Sqrt(dx * dx + dy * dy + dz * dz);
                        if (cm > maxCm) maxCm = cm;
                    }
                    if (maxDeg > 2.5f || maxCm > 1.0f)
                    {
                        animatedAttachBoneNames.Add(bn);
                        anyAttachAnimated = true;
                    }
                }
            }

            var animatedLocalRots = new Dictionary<NodeBuilder, Quaternion[]>();
            var animatedLocalPos = new Dictionary<NodeBuilder, Vector3[]>();
            var handledBones = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            for (int b = 0; b < boneCount; b++)
            {
                var track = seq.Tracks[b];
                var bName = boneInfos[b].Name.Text;
                bool isAnimAttach = animatedAttachBoneNames.Contains(bName);
                bool hasBaseRot = isRawAdditive && standBaseRot.ContainsKey(bName);
                bool hasBasePos = isRawAdditive && standBasePos.ContainsKey(bName);
                bool hasPoseDelta = poseDrivenBones.Contains(bName);
                if (!track.HasKeys() && !hasBaseRot && !hasBasePos && !hasPoseDelta) continue;
                if (!isAnimAttach && IsBlockedCompanionIdleBoneName(bName)) continue;
                if (!bonesCI.TryGetValue(bName, out var targetNode)) continue;

                handledBones.Add(bName);

                var basePose = bonePoses[b];
                var srcLocalRest = ToGltfQuaternion(basePose.Rotation);
                var srcLocalRestInv = Quaternion.Inverse(srcLocalRest);
                var srcRestPos = (Vector3)Gltf.SwapYZ(basePose.Translation * UnitScale);

                var tgtLocalRest = Quaternion.Normalize(targetNode.LocalTransform.Rotation);
                var tgtRestPos = targetNode.LocalTransform.Translation;
                var tgtWorldRest = GetNodeWorldRotation(targetNode);
                var qAlign = Quaternion.Normalize(Quaternion.Inverse(tgtWorldRest) * srcWorldRest[b]);
                var qAlignInv = Quaternion.Inverse(qAlign);

                // For parent-space translation delta alignment (maps UE local delta into target parent frame)
                Quaternion qParentAlign = Quaternion.Identity;
                if (targetNode.Parent is not null && boneInfos[b].ParentIndex >= 0 && boneInfos[b].ParentIndex < boneCount)
                {
                    var tgtParentWorld = GetNodeWorldRotation(targetNode.Parent);
                    var srcParentWorld = srcWorldRest[boneInfos[b].ParentIndex];
                    qParentAlign = Quaternion.Normalize(Quaternion.Inverse(tgtParentWorld) * srcParentWorld);
                }

                var standQ = standBaseRot.TryGetValue(bName, out var sbq) ? sbq : basePose.Rotation;
                var standP = standBasePos.TryGetValue(bName, out var sbp) ? sbp : basePose.Translation;

                bool isHipBone = bName.Equals("pelvis", StringComparison.OrdinalIgnoreCase)
                    || bName.Equals("hips", StringComparison.OrdinalIgnoreCase)
                    || bName.Equals("cog", StringComparison.OrdinalIgnoreCase)
                    || bName.Equals("body_01", StringComparison.OrdinalIgnoreCase)
                    || bName.Equals("root_jnt", StringComparison.OrdinalIgnoreCase);
                bool isFaceOrProp = IsCompanionFacialOrPropBone(bName);
                bool allowPos = isHipBone || isAnimAttach || isFaceOrProp || hasPoseDelta;

                bool emitRot = track.KeyQuat.Length > 0 || hasBaseRot || hasPoseDelta;
                var rotCurve = emitRot ? targetNode.UseRotation(clipName) : null;
                bool emitPos = allowPos && (track.KeyPos.Length > 0 || hasBasePos || hasPoseDelta);
                var posCurve = emitPos ? targetNode.UseTranslation(clipName) : null;

                var rotSamples = rotCurve is not null ? new Quaternion[sampleFrames.Count] : null;
                var posSamples = posCurve is not null ? new Vector3[sampleFrames.Count] : null;

                Quaternion? prevQ = null;
                for (int si = 0; si < sampleFrames.Count; si++)
                {
                    var (curSeq, f, tSec) = sampleFrames[si];
                    var curTrack = b < curSeq.Tracks.Count ? curSeq.Tracks[b] : track;
                    int curNumFrames = Math.Max(1, curSeq.NumFrames);
                    FQuat q;
                    FVector p;
                    if (isRawAdditive)
                    {
                        var qAdd = FQuat.Identity;
                        var pAdd = FVector.ZeroVector;
                        var sAdd = FVector.ZeroVector;
                        if (curTrack.HasKeys())
                        {
                            curTrack.GetBoneTransform(f, curNumFrames, ref qAdd, ref pAdd, ref sAdd);
                        }
                        q = curTrack.KeyQuat.Length > 0 ? (qAdd * standQ) : standQ;
                        q.Normalize();
                        p = curTrack.KeyPos.Length > 0 ? (standP + pAdd) : standP;
                    }
                    else
                    {
                        q = basePose.Rotation;
                        p = basePose.Translation;
                        var s = basePose.Scale3D;
                        if (curTrack.HasKeys())
                        {
                            curTrack.GetBoneTransform(f, curNumFrames, ref q, ref p, ref s);
                        }
                    }

                    // Compose UPoseAsset additive facial deltas onto the bone's animated local transform!
                    if (hasPoseDelta && poseDeltasPerFrame is not null
                        && poseDeltasPerFrame[si].TryGetValue(bName, out var pDelta))
                    {
                        q = pDelta.DeltaRot * q;
                        q.Normalize();
                        p = p + pDelta.DeltaPos;
                    }

                    if (rotCurve is not null)
                    {
                        var gq = ToGltfQuaternion(q);
                        var srcDelta = Quaternion.Normalize(srcLocalRestInv * gq);
                        var alignedDelta = Quaternion.Normalize(qAlign * srcDelta * qAlignInv);
                        var outQ = Quaternion.Normalize(tgtLocalRest * alignedDelta);
                        if (prevQ.HasValue && Quaternion.Dot(prevQ.Value, outQ) < 0f)
                            outQ = new Quaternion(-outQ.X, -outQ.Y, -outQ.Z, -outQ.W);
                        prevQ = outQ;
                        rotCurve.SetPoint(tSec, outQ);
                        rotSamples![si] = outQ;
                    }
                    if (posCurve is not null)
                    {
                        var curPos = (Vector3)Gltf.SwapYZ(p * UnitScale);
                        var deltaPos = curPos - srcRestPos;
                        Vector3 gp;
                        if (isHipBone || isAnimAttach)
                        {
                            gp = tgtRestPos + deltaPos * hipScale;
                        }
                        else
                        {
                            gp = tgtRestPos + Vector3.Transform(deltaPos, qParentAlign);
                        }
                        if (float.IsFinite(gp.X) && float.IsFinite(gp.Y) && float.IsFinite(gp.Z))
                        {
                            posCurve.SetPoint(tSec, gp);
                            posSamples![si] = gp;
                        }
                        else
                        {
                            posSamples![si] = tgtRestPos;
                        }
                    }
                }

                if (rotSamples is not null) animatedLocalRots[targetNode] = rotSamples;
                if (posSamples is not null) animatedLocalPos[targetNode] = posSamples;
            }

            // Apply UPoseAsset facial deltas to any facial bone present on the companion mesh
            // that did NOT appear in the animation skeleton's track list at all!
            if (poseDeltasPerFrame is not null && poseDrivenBones.Count > 0)
            {
                foreach (var pBone in poseDrivenBones)
                {
                    if (handledBones.Contains(pBone)) continue;
                    if (!bonesCI.TryGetValue(pBone, out var targetNode)) continue;

                    var tgtLocalRest = Quaternion.Normalize(targetNode.LocalTransform.Rotation);
                    var tgtRestPos = targetNode.LocalTransform.Translation;
                    var rotCurve = targetNode.UseRotation(clipName);
                    var posCurve = targetNode.UseTranslation(clipName);
                    Quaternion? prevQ = null;
                    for (int si = 0; si < sampleFrames.Count; si++)
                    {
                        float tSec = sampleFrames[si].TimeSec;
                        Quaternion outQ = tgtLocalRest;
                        Vector3 outP = tgtRestPos;
                        if (poseDeltasPerFrame[si].TryGetValue(pBone, out var pDelta))
                        {
                            var gDeltaQ = ToGltfQuaternion(pDelta.DeltaRot);
                            outQ = Quaternion.Normalize(gDeltaQ * tgtLocalRest);
                            var gDeltaP = (Vector3)Gltf.SwapYZ(pDelta.DeltaPos * UnitScale);
                            if (float.IsFinite(gDeltaP.X) && float.IsFinite(gDeltaP.Y) && float.IsFinite(gDeltaP.Z))
                                outP = tgtRestPos + gDeltaP;
                        }
                        if (prevQ.HasValue && Quaternion.Dot(prevQ.Value, outQ) < 0f)
                            outQ = new Quaternion(-outQ.X, -outQ.Y, -outQ.Z, -outQ.W);
                        prevQ = outQ;
                        rotCurve.SetPoint(tSec, outQ);
                        posCurve.SetPoint(tSec, outP);
                    }
                }
            }

            // Optional gentle tail-wag overlay for quadrupeds (*_COR_Tail_Mild_ADD)
            if (tailOverlayAnim is not null)
            {
                try
                {
                    var (tailSet, _) = ConvertAnimsResilient(tailOverlayAnim);
                    var tSeq = tailSet.Sequences
                        .Where(s => s.NumFrames > 1 && s.Tracks.Count > 0)
                        .OrderByDescending(s => s.NumFrames)
                        .FirstOrDefault();
                    if (tSeq is not null)
                    {
                        bool tailIsRawAdditive = tSeq._hasAdditiveTracks
                            || (tailOverlayAnim is UAnimSequence tuSeq
                                && tuSeq.AdditiveAnimType != EAdditiveAnimationType.AAT_None
                                && !tuSeq.IsValidAdditive());

                        var tSkel = tailSet.Skeleton.ReferenceSkeleton;
                        var tInfos = tSkel.FinalRefBoneInfo;
                        var tPoses = tSkel.FinalRefBonePose;
                        int tCount = Math.Min(Math.Min(tInfos.Length, tPoses.Length), tSeq.Tracks.Count);
                        var tSrcWorldRest = new Quaternion[tCount];
                        for (int i = 0; i < tCount; i++)
                        {
                            var lr = ToGltfQuaternion(tPoses[i].Rotation);
                            int pi = tInfos[i].ParentIndex;
                            tSrcWorldRest[i] = (pi >= 0 && pi < i) ? Quaternion.Normalize(tSrcWorldRest[pi] * lr) : lr;
                        }
                        float tFps = tSeq.FramesPerSecond > 1.0f ? tSeq.FramesPerSecond : 30.0f;
                        int tNumFrames = Math.Max(1, tSeq.NumFrames);

                        for (int b = 0; b < tCount; b++)
                        {
                            var bName = tInfos[b].Name.Text;
                            if (!bName.StartsWith("tail", StringComparison.OrdinalIgnoreCase)) continue;
                            var tTrack = tSeq.Tracks[b];
                            if (tTrack.KeyQuat.Length == 0) continue;
                            if (!bonesCI.TryGetValue(bName, out var targetNode)) continue;

                            var basePose = tPoses[b];
                            var tailStandQ = standBaseRot.TryGetValue(bName, out var tsbq) ? tsbq : basePose.Rotation;
                            var srcLocalRestInv = Quaternion.Inverse(ToGltfQuaternion(basePose.Rotation));
                            var tgtLocalRest = Quaternion.Normalize(targetNode.LocalTransform.Rotation);
                            var tgtWorldRest = GetNodeWorldRotation(targetNode);
                            var qAlign = Quaternion.Normalize(Quaternion.Inverse(tgtWorldRest) * tSrcWorldRest[b]);
                            var qAlignInv = Quaternion.Inverse(qAlign);

                            var rotCurve = targetNode.UseRotation(clipName);
                            var rotSamples = new Quaternion[sampleFrames.Count];
                            Quaternion? prevQ = null;
                            for (int si = 0; si < sampleFrames.Count; si++)
                            {
                                float tSec = sampleFrames[si].TimeSec;
                                int tf = ((int)MathF.Round(tSec * tFps)) % tNumFrames;
                                FQuat q;
                                if (tailIsRawAdditive)
                                {
                                    var qAdd = FQuat.Identity;
                                    var pAdd = FVector.ZeroVector;
                                    var sAdd = FVector.ZeroVector;
                                    tTrack.GetBoneTransform(tf, tNumFrames, ref qAdd, ref pAdd, ref sAdd);
                                    q = qAdd * tailStandQ;
                                    q.Normalize();
                                }
                                else
                                {
                                    q = basePose.Rotation;
                                    var p = basePose.Translation;
                                    var s = basePose.Scale3D;
                                    tTrack.GetBoneTransform(tf, tNumFrames, ref q, ref p, ref s);
                                }

                                var gq = ToGltfQuaternion(q);
                                var srcDelta = Quaternion.Normalize(srcLocalRestInv * gq);
                                var alignedDelta = Quaternion.Normalize(qAlign * srcDelta * qAlignInv);
                                var outQ = Quaternion.Normalize(tgtLocalRest * alignedDelta);
                                if (prevQ.HasValue && Quaternion.Dot(prevQ.Value, outQ) < 0f)
                                    outQ = new Quaternion(-outQ.X, -outQ.Y, -outQ.Z, -outQ.W);
                                prevQ = outQ;
                                rotCurve.SetPoint(tSec, outQ);
                                rotSamples[si] = outQ;
                            }
                            animatedLocalRots[targetNode] = rotSamples;
                        }
                    }
                }
                catch { }
            }

            // Lock non-zero root-parented attach / attach_emote_* accessory bones to their nearest body anchor
            // (typically `head` for hats/crowns/pumpkins/oranges, or `spine_05`/`pelvis` for body props).
            if (bonesCI.TryGetValue("root", out var rootNode))
            {
                var candidateAnchorNames = new[]
                {
                    "head", "neck_02", "neck_01", "spine_05", "spine_04", "spine_03", "spine_01", "pelvis", "body_01"
                };
                var availableAnchors = new List<(string Name, NodeBuilder Node, Vector3 RestWorldPos)>();
                foreach (var an in candidateAnchorNames)
                {
                    if (bonesCI.TryGetValue(an, out var aNode))
                    {
                        availableAnchors.Add((an, aNode, aNode.WorldMatrix.Translation));
                    }
                }

                if (availableAnchors.Count > 0 && Matrix4x4.Invert(rootNode.WorldMatrix, out var rootRestWorldInv))
                {
                    Matrix4x4 EvalWorldMatrixAtFrame(NodeBuilder node, int si)
                    {
                        var chain = new List<NodeBuilder>();
                        for (var cur = node; cur is not null; cur = cur.Parent)
                            chain.Add(cur);
                        Matrix4x4 world = Matrix4x4.Identity;
                        for (int ci = chain.Count - 1; ci >= 0; ci--)
                        {
                            var n = chain[ci];
                            var lt = n.LocalTransform;
                            var pos = animatedLocalPos.TryGetValue(n, out var pa) ? pa[si] : lt.Translation;
                            var rot = animatedLocalRots.TryGetValue(n, out var ra) ? ra[si] : lt.Rotation;
                            var scl = lt.Scale;
                            var localMat = Matrix4x4.CreateScale(scl)
                                * Matrix4x4.CreateFromQuaternion(Quaternion.Normalize(rot))
                                * Matrix4x4.CreateTranslation(pos);
                            world = localMat * world;
                        }
                        return world;
                    }

                    foreach (var kv in bonesCI)
                    {
                        var bn = kv.Key;
                        var attachNode = kv.Value;
                        if (attachNode.Parent != rootNode) continue;
                        if (!bn.Equals("attach", StringComparison.OrdinalIgnoreCase)
                            && !bn.StartsWith("attach_emote", StringComparison.OrdinalIgnoreCase))
                            continue;
                        // NEVER overwrite an attach_emote_* bone that has real emote choreography (e.g. Puss in Boots holding his hat!)
                        if (animatedAttachBoneNames.Contains(bn))
                            continue;
                        if (attachNode.LocalTransform.Translation.LengthSquared() <= 0.0004f)
                            continue;

                        var attachRestWorld = attachNode.WorldMatrix;
                        var attachPos = attachRestWorld.Translation;

                        // Pick closest body anchor (prefer `head` when attach is at or above head height, e.g. hats/crowns)
                        NodeBuilder? bestAnchor = null;
                        float bestDist = float.MaxValue;
                        foreach (var (an, aNode, aPos) in availableAnchors)
                        {
                            float d = Vector3.Distance(attachPos, aPos);
                            if (an == "head" && attachPos.Y >= aPos.Y - 0.05f) d *= 0.65f;
                            if (d < bestDist)
                            {
                                bestDist = d;
                                bestAnchor = aNode;
                            }
                        }
                        if (bestAnchor is null) continue;
                        if (!Matrix4x4.Invert(bestAnchor.WorldMatrix, out var anchorRestWorldInv)) continue;

                        // Rigid rest offset in anchor space: attachRestWorld = M_offset * anchorRestWorld
                        var offsetInAnchor = attachRestWorld * anchorRestWorldInv;
                        var aRotCurve = attachNode.UseRotation(clipName);
                        var aPosCurve = attachNode.UseTranslation(clipName);
                        Quaternion? prevAttachQ = null;

                        for (int si = 0; si < sampleFrames.Count; si++)
                        {
                            float tSec = sampleFrames[si].TimeSec;
                            var anchorAnimWorld = EvalWorldMatrixAtFrame(bestAnchor, si);
                            var attachAnimWorld = offsetInAnchor * anchorAnimWorld;
                            var attachLocalMat = attachAnimWorld * rootRestWorldInv;
                            if (Matrix4x4.Decompose(attachLocalMat, out _, out var outRot, out var outPos))
                            {
                                outRot = Quaternion.Normalize(outRot);
                                if (prevAttachQ.HasValue && Quaternion.Dot(prevAttachQ.Value, outRot) < 0f)
                                    outRot = new Quaternion(-outRot.X, -outRot.Y, -outRot.Z, -outRot.W);
                                prevAttachQ = outRot;
                                aRotCurve.SetPoint(tSec, outRot);
                                if (float.IsFinite(outPos.X) && float.IsFinite(outPos.Y) && float.IsFinite(outPos.Z))
                                    aPosCurve.SetPoint(tSec, outPos);
                            }
                        }
                    }
                }
            }
        }
        catch { }
        return anyAttachAnimated;
    }

    /// <summary>
    /// Extracts genuine Niagara/Particle VFX notifies AND optional sibling Emote 3D Props
    /// (`Props/Emotes/<Stem>/*` + `*_Prop_Emote_M` / `*_Emote_Prop_Montage`) for CompanionEmotes!
    /// </summary>
    private static void ExtractCompanionEmoteVfxAndProps(
        DefaultFileProvider provider,
        UObject companionObj,
        UAnimationAsset companionEmoteAnim,
        bool attachAlreadyAnimated,
        Dictionary<string, NodeBuilder> sharedBones,
        NodeBuilder armatureRoot,
        SceneBuilder sceneBuilder,
        ExportOptions options,
        ExportSession session,
        GltfMaterialFormat materialFormat,
        Dictionary<string, MaterialBuilder> materialCache,
        JsonArray propsMeta,
        JsonArray vfxMeta,
        float totalDuration)
    {
        var stem = ExtractCosmeticStem(companionObj.Name);
        var stemLower = stem.ToLowerInvariant();

        void HarvestVfxFromAnim(UAnimationAsset? anim, string defaultSocket)
        {
            if (anim is null) return;
            if (!anim.TryGetValue(out FStructFallback[] notifies, "Notifies") || notifies is null) return;
            foreach (var n in notifies)
            {
                try
                {
                    UObject? tgt = null;
                    if (n.TryGetValue(out FPackageIndex sr, "NotifyStateClass") && !sr.IsNull) sr.TryLoad(out tgt);
                    else if (n.TryGetValue(out FPackageIndex nr, "Notify") && !nr.IsNull) nr.TryLoad(out tgt);
                    if (tgt is null) continue;
                    var tType = tgt.ExportType;
                    if (!tType.Contains("Niagara", StringComparison.OrdinalIgnoreCase)
                        && !tType.Contains("Particle", StringComparison.OrdinalIgnoreCase))
                        continue;

                    float st = ExtractNotifyStartTime(n);
                    float dur = 0f;
                    n.TryGetValue(out dur, "Duration");
                    if (dur <= 0.05f) dur = 0.9f;

                    string tmpl = "";
                    foreach (var tProp in new[] { "Template", "PSTemplate", "NiagaraSystem", "SystemTemplate" })
                    {
                        if (tgt.TryGetValue(out FPackageIndex tPkg, tProp) && !tPkg.IsNull)
                        {
                            tmpl = tPkg.Name;
                            break;
                        }
                        if (tgt.TryGetValue(out FSoftObjectPath tSoft, tProp) && !string.IsNullOrWhiteSpace(tSoft.AssetPathName.Text))
                        {
                            tmpl = Path.GetFileNameWithoutExtension(NormalizeAssetObjectPath(tSoft.AssetPathName.Text));
                            break;
                        }
                    }

                    Vector3 locOff = Vector3.Zero;
                    if (tgt.TryGetValue(out FVector lv, "LocationOffset"))
                        locOff = (Vector3)Gltf.SwapYZ(lv * UnitScale);

                    string sock = defaultSocket;
                    if (tgt.TryGetValue(out FName sn, "SocketName") && !string.IsNullOrWhiteSpace(sn.Text) && sn.Text != "None")
                        sock = sharedBones.ContainsKey(sn.Text) ? sn.Text : defaultSocket;

                    vfxMeta.Add(new JsonObject
                    {
                        ["name"] = tgt.Name,
                        ["templateName"] = string.IsNullOrWhiteSpace(tmpl) ? tType : tmpl,
                        ["socketName"] = sock,
                        ["locationOffset"] = new JsonArray(MathF.Round(locOff.X, 4), MathF.Round(locOff.Y, 4), MathF.Round(locOff.Z, 4)),
                        ["startTime"] = MathF.Round(st, 3),
                        ["duration"] = MathF.Round(dur, 3),
                        ["sizeMultiplier"] = 0.75f,
                        ["spawnCountMultiplier"] = 1.0f,
                        ["colorA"] = TryReadHexColor(tgt, "ColorA") ?? TryReadHexColor(tgt, "Color") ?? TryReadHexColor(tgt, "PrimaryColor"),
                        ["colorB"] = TryReadHexColor(tgt, "ColorB") ?? TryReadHexColor(tgt, "SecondaryColor"),
                        ["colorC"] = TryReadHexColor(tgt, "ColorC")
                    });
                }
                catch { }
            }
        }

        // 1. Harvest VFX notifies directly from CompanionEmote montage/sequence
        HarvestVfxFromAnim(companionEmoteAnim, sharedBones.ContainsKey("root") ? "root" : "pelvis");

        // 2. Discover sibling *_Prop_Emote_M / *_Emote_Prop_Montage & Props/Emotes/<Stem>/Meshes/*
        if (string.IsNullOrWhiteSpace(stemLower) || stemLower.Length < 3) return;

        UAnimationAsset? propEmoteAnim = null;
        string? propMeshPkgPath = null;
        foreach (var key in provider.Files.Keys)
        {
            if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
            var norm = key.Replace('\\', '/');
            var lower = norm.ToLowerInvariant();
            if (!lower.Contains("cosmeticcompanions/content/")) continue;

            var fn = Path.GetFileNameWithoutExtension(lower);
            if ((lower.Contains("/" + stemLower + "/") || fn.Contains(stemLower))
                && (fn.Contains("prop_emote") || fn.Contains("emote_prop")))
            {
                if (propEmoteAnim is null || fn.EndsWith("_m") || fn.EndsWith("_montage"))
                {
                    if (provider.TryLoadPackageObject(norm[..^7], out var pa) && pa is UAnimationAsset paa)
                        propEmoteAnim = paa;
                }
            }
            if (lower.Contains($"/props/emotes/{stemLower}/")
                && (fn.StartsWith("skm_") || fn.StartsWith("sm_") || fn.StartsWith("sk_"))
                && !fn.Contains("skeleton") && !fn.Contains("animbp") && !fn.Contains("physics"))
            {
                // For pets like MarlinYeast whose own attach_emote_01 hat is already animated in-place,
                // skip spawning the HideAcc duplicate gadget hat!
                if (attachAlreadyAnimated && fn.Contains("gadget")) continue;
                propMeshPkgPath ??= norm[..^7];
            }
        }

        // Harvest Niagara VFX notifies embedded on the sibling Prop_Emote montage (e.g. MarlinYeast PropSpawn sparkles!)
        if (propEmoteAnim is not null)
        {
            HarvestVfxFromAnim(propEmoteAnim, sharedBones.ContainsKey("root") ? "root" : "pelvis");
        }

        // Export dedicated external companion emote 3D prop (e.g. Maracas, Scroll, Pac-Man prop, Popcorn bucket)
        if (propMeshPkgPath is not null && provider.TryLoadPackageObject(propMeshPkgPath, out var propObj) && propObj is not null)
        {
            try
            {
                string parentBoneName = sharedBones.ContainsKey("root") ? "root" : sharedBones.Keys.First();
                var parentNode = sharedBones.TryGetValue(parentBoneName, out var pn) ? pn : armatureRoot;
                string propNodeName = $"EMOTE_PROP_0__{parentBoneName}";
                var propMountNode = parentNode.CreateNode(propNodeName);
                int exported = 0;

                if (propObj is USkeletalMesh pSkel)
                {
                    using var pDto = new SkeletalMeshDto(pSkel, options);
                    if (pDto.LODs.Count > 0)
                    {
                        var pBones = new Dictionary<string, NodeBuilder>(StringComparer.OrdinalIgnoreCase);
                        var pJoints = MergeSkeletonBones(pDto.Bones, propMountNode, pBones, "prop0__");
                        if (propEmoteAnim is not null)
                        {
                            try
                            {
                                var (pSet, _) = ConvertAnimsResilient(propEmoteAnim);
                                var validPropSeqs = pSet.Sequences.Where(s => !s.IsAdditive && s.NumFrames > 0 && s.Tracks.Count > 0).OrderBy(s => s.StartPos).ToList();
                                if (validPropSeqs.Count > 0)
                                    ApplyPropAnimationsToNodes(validPropSeqs, pDto.Bones, pJoints, "CompanionEmote", 0f, totalDuration);
                            }
                            catch { }
                        }
                        var pMb = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexJoints4>($"{propNodeName}_{pSkel.Name}");
                        PopulateMeshSections(pMb, pDto.LODs[0], new Dictionary<int, UMaterialInterface>(), null, options, session, materialFormat, materialCache, isSkinned: true);
                        sceneBuilder.AddSkinnedMesh(pMb, propMountNode.WorldMatrix, pJoints);
                        exported++;
                    }
                }
                else if (propObj is UStaticMesh pStat)
                {
                    using var pDto = new StaticMeshDto(pStat, options);
                    if (pDto.LODs.Count > 0)
                    {
                        var pMb = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>($"{propNodeName}_{pStat.Name}");
                        PopulateMeshSections(pMb, pDto.LODs[0], new Dictionary<int, UMaterialInterface>(), null, options, session, materialFormat, materialCache, isSkinned: false);
                        sceneBuilder.AddRigidMesh(pMb, propMountNode);
                        exported++;
                    }
                }

                if (exported > 0)
                {
                    propsMeta.Add(new JsonObject
                    {
                        ["nodeName"] = propNodeName,
                        ["propName"] = propObj.Name,
                        ["socketName"] = parentBoneName,
                        ["startTime"] = 0f,
                        ["duration"] = MathF.Round(totalDuration, 3),
                        ["hasPropAnim"] = propEmoteAnim is not null
                    });
                }
            }
            catch { }
        }

        // Also check CosmeticCompanions/Content/FX/Builtins/<Stem> if no notifies were harvested directly
        if (vfxMeta.Count == 0)
        {
            foreach (var key in provider.Files.Keys)
            {
                if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                var norm = key.Replace('\\', '/');
                var lower = norm.ToLowerInvariant();
                if (!lower.Contains($"cosmeticcompanions/content/fx/builtins/{stemLower}/")) continue;
                var fn = Path.GetFileNameWithoutExtension(norm);
                if (!fn.Contains("Emote", StringComparison.OrdinalIgnoreCase)) continue;
                vfxMeta.Add(new JsonObject
                {
                    ["name"] = fn,
                    ["templateName"] = fn,
                    ["socketName"] = sharedBones.ContainsKey("pelvis") ? "pelvis" : "root",
                    ["locationOffset"] = new JsonArray(0f, 0.35f, 0f),
                    ["startTime"] = 0.35f,
                    ["duration"] = MathF.Round(MathF.Max(2.5f, totalDuration - 0.8f), 3),
                    ["sizeMultiplier"] = 0.75f,
                    ["spawnCountMultiplier"] = 1.0f
                });
                if (vfxMeta.Count >= 2) break;
            }
        }
    }

    /// <summary>
    /// Serializes a Skin's own UPoseAsset facial bone deltas (in glTF coordinates) for bones present
    /// in the exported skin skeleton so Three.js Studio retargeting can evaluate ANY Fortnite emote's
    /// facial curves with 100% exact per-skin head anatomy!
    /// </summary>
    private static JsonObject? BuildSkinFacePosesJson(PoseAssetData poseAsset, Dictionary<string, NodeBuilder> sharedBones)
    {
        var posesJson = new JsonObject();
        foreach (var kv in poseAsset.PosesByName)
        {
            var poseArr = new JsonArray();
            var usedBones = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var d in kv.Value)
            {
                NodeBuilder? boneNode = null;
                bool matchedExact = false;
                if (sharedBones.TryGetValue(d.BoneName, out var exactNode))
                {
                    boneNode = exactNode;
                    matchedExact = true;
                }
                else if (SkinFacialBoneAliases.TryGetValue(d.BoneName, out var aliases))
                {
                    foreach (var al in aliases)
                    {
                        if (sharedBones.TryGetValue(al, out var alNode))
                        {
                            boneNode = alNode;
                            break;
                        }
                    }
                }
                if (boneNode is null || !usedBones.Add(boneNode.Name)) continue;

                var gq = ToGltfQuaternion(d.Rotation);
                if (!matchedExact)
                    gq = AlignPoseDeltaToTargetParent(gq, d.BoneName, boneNode, poseAsset);
                if (gq.W < 0f) gq = new Quaternion(-gq.X, -gq.Y, -gq.Z, -gq.W);
                var gp = (Vector3)Gltf.SwapYZ(d.Location * UnitScale);
                bool hasRot = MathF.Abs(1f - gq.W) > 1e-4f;
                // Only emit position deltas on exact matching head rigs (MetaHuman FACIAL_* uses rotation-only deltas to avoid stretching)
                bool hasPos = matchedExact && gp.LengthSquared() > 1e-8f;
                if (!hasRot && !hasPos) continue;
                poseArr.Add(new JsonObject
                {
                    ["b"] = boneNode.Name,
                    ["q"] = hasRot ? new JsonArray(MathF.Round(gq.X, 4), MathF.Round(gq.Y, 4), MathF.Round(gq.Z, 4), MathF.Round(gq.W, 4)) : null,
                    ["p"] = hasPos ? new JsonArray(MathF.Round(gp.X, 5), MathF.Round(gp.Y, 5), MathF.Round(gp.Z, 5)) : null
                });
            }
            if (poseArr.Count > 0)
                posesJson[kv.Key.ToLowerInvariant()] = poseArr;
        }
        return posesJson.Count > 0 ? posesJson : null;
    }

    /// <summary>
    /// Resolves the genuine Fortnite Lobby Idle animation for an AthenaCharacterItemDefinition:
    /// 1) Custom per-skin `FrontendAnimMontageIdleOverride` (Alastor, Charlie, Vagatha, Aria, Po, etc.)
    /// 2) `DefaultMontageLookupTable` (`MontageLookupDataArray` Idle entry)
    /// 3) Official gender/body-type BR lobby idle (`Female_Commando_Idle_01_M`, `Male_Commando_Idle_01_M`, `Male_Large_Idle_01`).
    /// </summary>
    private static UAnimationAsset? ResolveSkinLobbyIdleAnimation(DefaultFileProvider provider, UObject skinObj)
    {
        // 1. Custom per-skin lobby idle override
        foreach (var prop in new[] { "FrontendAnimMontageIdleOverride", "FrontEndAnimMontageIdleOverride", "LobbyIdleMontage" })
        {
            if (TryLoadReferencedObject<UAnimationAsset>(skinObj, prop, out var customIdle) && customIdle is not null)
                return customIdle;
        }

        // 2. DefaultMontageLookupTable -> MontageLookupDataArray
        if (TryLoadReferencedObject<UObject>(skinObj, "DefaultMontageLookupTable", out var lut) && lut is not null)
        {
            if (lut.TryGetValue(out FStructFallback[] entries, "MontageLookupDataArray") && entries is not null)
            {
                UAnimationAsset? firstValid = null;
                foreach (var entry in entries)
                {
                    UAnimationAsset? candidate = null;
                    if (entry.TryGetValue(out FSoftObjectPath softM, "AnimMontage") && !string.IsNullOrWhiteSpace(softM.AssetPathName.Text))
                    {
                        try { softM.TryLoad<UAnimationAsset>(out candidate); } catch { }
                    }
                    else if (entry.TryGetValue(out FPackageIndex pkgM, "AnimMontage") && !pkgM.IsNull)
                    {
                        try { pkgM.TryLoad<UAnimationAsset>(out candidate); } catch { }
                    }
                    if (candidate is null) continue;
                    firstValid ??= candidate;
                    var nm = candidate.Name;
                    if (nm.Contains("Idle", StringComparison.OrdinalIgnoreCase)
                        || nm.Contains("Lobby", StringComparison.OrdinalIgnoreCase))
                    {
                        return candidate;
                    }
                }
                if (firstValid is not null) return firstValid;
            }
        }

        // 3. Official gender/body-type BR Lobby Idle fallback from mounted game paks
        bool isFemale = false;
        bool isLarge = false;
        foreach (var p in skinObj.Properties)
        {
            var pName = p.Name.Text ?? "";
            var valStr = p.Tag?.GenericValue?.ToString() ?? "";
            if (pName.Equals("Gender", StringComparison.OrdinalIgnoreCase)
                && valStr.Contains("Female", StringComparison.OrdinalIgnoreCase))
            {
                isFemale = true;
            }
            if (valStr.Contains("XLarge", StringComparison.OrdinalIgnoreCase)
                || valStr.Contains("Large", StringComparison.OrdinalIgnoreCase))
            {
                isLarge = true;
            }
        }
        if (!isFemale && skinObj.Name.Contains("_F_", StringComparison.OrdinalIgnoreCase))
            isFemale = true;

        string[] fallbackPaths = isFemale
            ? [
                "/BRCosmetics/Animation/Game/MainPlayer/Menu/BR/Female_Commando_Idle_01_M",
                "/Game/Animation/Game/MainPlayer/Menu/BR/Female_Commando_Idle_01_M",
                "/BRCosmetics/Animation/Game/MainPlayer/Menu/BR/Female_LobbyIdle_HandOnHip_L_Montage",
                "/Game/Animation/Game/MainPlayer/Menu/BR/Female_LobbyIdle_HandOnHip_L_Montage",
                "/BRCosmetics/Animation/Game/MainPlayer/Menu/BR/Female_Commando_Idle_02_Montage",
            ]
            : isLarge
                ? [
                    "/Game/Animation/Game/MainPlayer/Menu/BR/Male_Large_Idle_01",
                    "/Game/Animation/Game/MainPlayer/Menu/BR/Male_Commando_Idle_01_M",
                    "/BRCosmetics/Animation/Game/MainPlayer/Menu/BR/Male_LobbyIdle_HandsDownWide_Montage",
                ]
                : [
                    "/Game/Animation/Game/MainPlayer/Menu/BR/Male_Commando_Idle_01_M",
                    "/BRCosmetics/Animation/Game/MainPlayer/Menu/BR/Male_LobbyIdle_HandsDownWide_Montage",
                    "/Game/Animation/Game/MainPlayer/Menu/BR/Male_LobbyIdle_HandsDownWide_Montage",
                    "/Game/Animation/Game/MainPlayer/Menu/BR/Male_commando_Idle_2_M",
                ];

        foreach (var path in fallbackPaths)
        {
            var loaded = LoadRequestedObject(provider, path);
            if (loaded is UAnimationAsset anim) return anim;
        }
        return null;
    }

    private static bool IsSafeLobbyIdleBodyBone(string boneName)
    {
        var lower = boneName.Trim().ToLowerInvariant();
        if (lower is "pelvis" or "hips"
            or "spine_01" or "spine_02" or "spine_03" or "spine_04" or "spine_05"
            or "neck_01" or "neck_02" or "head"
            or "clavicle_l" or "upperarm_l" or "lowerarm_l" or "hand_l"
            or "clavicle_r" or "upperarm_r" or "lowerarm_r" or "hand_r"
            or "thigh_l" or "calf_l" or "foot_l" or "ball_l"
            or "thigh_r" or "calf_r" or "foot_r" or "ball_r")
            return true;
        if (lower.StartsWith("thumb_") || lower.StartsWith("index_") || lower.StartsWith("middle_")
            || lower.StartsWith("ring_") || lower.StartsWith("pinky_")
            || lower.StartsWith("metacarpal_"))
            return true;
        return false;
    }

    private static bool IsFacialBoneName(string boneName)
    {
        if (string.IsNullOrWhiteSpace(boneName)) return false;
        var lower = boneName.Trim().ToLowerInvariant();
        return lower.StartsWith("l_lip") || lower.StartsWith("r_lip") || lower.StartsWith("c_lip")
            || lower.StartsWith("l_brow") || lower.StartsWith("r_brow") || lower.StartsWith("c_brow")
            || lower.StartsWith("l_eye") || lower.StartsWith("r_eye") || lower.StartsWith("c_eye")
            || lower.StartsWith("l_eyeball") || lower.StartsWith("r_eyeball")
            || lower.StartsWith("l_cheek") || lower.StartsWith("r_cheek")
            || lower.StartsWith("l_lid") || lower.StartsWith("r_lid")
            || lower.StartsWith("l_nose") || lower.StartsWith("r_nose") || lower.StartsWith("c_nose")
            || lower.StartsWith("l_mouth") || lower.StartsWith("r_mouth") || lower.StartsWith("c_mouth")
            || lower.StartsWith("c_jaw") || lower == "jaw"
            || lower.StartsWith("tongue") || lower.StartsWith("teeth")
            || lower.StartsWith("upper_teeth") || lower.StartsWith("lower_teeth")
            || lower.StartsWith("facial_") || lower.StartsWith("fac_")
            || lower.Contains("_lip_") || lower.Contains("_brow_") || lower.Contains("_eyelid");
    }

    private static Quaternion ClampQuaternionAngle(Quaternion q, float maxRadians)
    {
        var n = Quaternion.Normalize(q);
        if (n.W < 0f) n = new Quaternion(-n.X, -n.Y, -n.Z, -n.W);
        float w = Math.Clamp(n.W, -1f, 1f);
        float halfAngle = MathF.Acos(w);
        if (halfAngle * 2f <= maxRadians || halfAngle < 1e-5f) return n;
        float sinHalf = MathF.Sin(halfAngle);
        if (sinHalf < 1e-5f) return Quaternion.Identity;
        float targetHalf = maxRadians * 0.5f;
        float scale = MathF.Sin(targetHalf) / sinHalf;
        return Quaternion.Normalize(new Quaternion(n.X * scale, n.Y * scale, n.Z * scale, MathF.Cos(targetHalf)));
    }

    private static Quaternion GetNodeWorldRotation(NodeBuilder node)
    {
        return Matrix4x4.Decompose(node.WorldMatrix, out _, out var worldRot, out _)
            ? Quaternion.Normalize(worldRot)
            : Quaternion.Identity;
    }

    private static void TryEmbedLobbyIdleAnimation(
        UAnimationAsset idleAnim,
        Dictionary<string, NodeBuilder> sharedBones,
        string clipName,
        PoseAssetData? poseAsset = null,
        Dictionary<string, List<(float Time, float Value)>>? fallbackFaceCurves = null,
        float fallbackFaceLoopDur = 0f)
    {
        try
        {
            var (animSet, _) = ConvertAnimsResilient(idleAnim);
            if (animSet.Sequences.Count == 0) return;

            var seq = animSet.Sequences
                .Where(s => !s.IsAdditive && s.NumFrames > 0 && s.Tracks.Count > 0)
                .OrderByDescending(s => s.NumFrames)
                .FirstOrDefault()
                ?? animSet.Sequences.FirstOrDefault(s => s.NumFrames > 0 && s.Tracks.Count > 0);
            if (seq is null) return;

            var refSkel = animSet.Skeleton.ReferenceSkeleton;
            var boneInfos = refSkel.FinalRefBoneInfo;
            var bonePoses = refSkel.FinalRefBonePose;
            int boneCount = Math.Min(Math.Min(boneInfos.Length, bonePoses.Length), seq.Tracks.Count);
            if (boneCount == 0) return;

            // Precompute source world rest rotations for safe delta facial retargeting
            var srcWorldRest = new Quaternion[boneCount];
            for (int i = 0; i < boneCount; i++)
            {
                var localR = ToGltfQuaternion(bonePoses[i].Rotation);
                int pi = boneInfos[i].ParentIndex;
                srcWorldRest[i] = (pi >= 0 && pi < i)
                    ? Quaternion.Normalize(srcWorldRest[pi] * localR)
                    : localR;
            }

            // Compute pelvis height ratio so tall/short skins stay grounded on the pedestal
            float animPelvisY = 0.931f;
            float targetPelvisY = 0.931f;
            for (int i = 0; i < boneCount; i++)
            {
                if (boneInfos[i].Name.Text.Equals("pelvis", StringComparison.OrdinalIgnoreCase))
                {
                    var tp = (Vector3)Gltf.SwapYZ(bonePoses[i].Translation * UnitScale);
                    if (tp.Y > 0.2f) animPelvisY = tp.Y;
                    break;
                }
            }
            if (sharedBones.TryGetValue("pelvis", out var tgtPelvisNode))
            {
                float py = tgtPelvisNode.LocalTransform.Translation.Y;
                if (py > 0.2f) targetPelvisY = py;
            }
            float hipScale = Math.Clamp(targetPelvisY / MathF.Max(animPelvisY, 0.2f), 0.55f, 1.45f);

            // Parallel retarget helper mirror map (Hello Neighbor dfrm_*/Ret* arms)
            var parallelMirrors = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
            {
                ["clavicle_l"] = ["dfrm_clavicle_l", "clavicleRet_l"],
                ["upperarm_l"] = ["upperRetArm_l", "dfrm_upperarm_l"],
                ["lowerarm_l"] = ["lowerRetArm_l", "dfrm_lowerarm_l"],
                ["hand_l"] = ["handRet_l", "dfrm_hand_l"],
                ["clavicle_r"] = ["dfrm_clavicle_r", "clavicleRet_r"],
                ["upperarm_r"] = ["upperRetArm_r", "dfrm_upperarm_r"],
                ["lowerarm_r"] = ["lowerRetArm_r", "dfrm_lowerarm_r"],
                ["hand_r"] = ["handRet_r", "dfrm_hand_r"],
            };

            // Expanded bidirectional facial alias bridge (Classic Fortnite face rig <-> UE5 MetaHuman FACIAL_* rig)
            var facialAliases = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
            {
                ["c_jaw"] = ["FACIAL_C_Jaw", "jaw"],
                ["jaw"] = ["FACIAL_C_Jaw", "C_jaw"],
                ["l_eye"] = ["FACIAL_L_Eye", "l_eyeball"],
                ["r_eye"] = ["FACIAL_R_Eye", "r_eyeball"],
                ["l_eyeball"] = ["L_eye", "FACIAL_L_Eye"],
                ["r_eyeball"] = ["R_eye", "FACIAL_R_Eye"],
                ["l_eye_lid_upper_mid"] = ["L_lid_upper_mid", "FACIAL_L_EyelidUpperA"],
                ["r_eye_lid_upper_mid"] = ["R_lid_upper_mid", "FACIAL_R_EyelidUpperA"],
                ["l_lid_upper_mid"] = ["L_eye_lid_upper_mid", "FACIAL_L_EyelidUpperA"],
                ["r_lid_upper_mid"] = ["R_eye_lid_upper_mid", "FACIAL_R_EyelidUpperA"],
                ["l_eye_lid_lower_mid"] = ["L_lid_lower_mid", "FACIAL_L_EyelidLowerA"],
                ["r_eye_lid_lower_mid"] = ["R_lid_lower_mid", "FACIAL_R_EyelidLowerA"],
                ["l_lid_lower_mid"] = ["L_eye_lid_lower_mid", "FACIAL_L_EyelidLowerA"],
                ["r_lid_lower_mid"] = ["R_eye_lid_lower_mid", "FACIAL_R_EyelidLowerA"],
                ["l_lip_corner"] = ["FACIAL_L_LipCorner"],
                ["r_lip_corner"] = ["FACIAL_R_LipCorner"],
                ["c_lip_upper_mid"] = ["FACIAL_C_MouthUpper"],
                ["c_lip_lower_mid"] = ["FACIAL_C_MouthLower", "FACIAL_C_LowerLipRotation"],
                ["l_lip_upper_outer"] = ["FACIAL_L_LipUpperOuter"],
                ["r_lip_upper_outer"] = ["FACIAL_R_LipUpperOuter"],
                ["l_lip_lower_outer"] = ["FACIAL_L_LipLowerOuter"],
                ["r_lip_lower_outer"] = ["FACIAL_R_LipLowerOuter"],
                ["l_brow_mid"] = ["FACIAL_L_ForeheadMid", "FACIAL_L_ForeheadIn"],
                ["r_brow_mid"] = ["FACIAL_R_ForeheadMid", "FACIAL_R_ForeheadIn"],
                ["l_brow_outer"] = ["FACIAL_L_ForeheadOut"],
                ["r_brow_outer"] = ["FACIAL_R_ForeheadOut"],
                ["c_brow_mid"] = ["FACIAL_C_Forehead"],
                ["l_cheek_inner"] = ["FACIAL_L_CheekInner"],
                ["r_cheek_inner"] = ["FACIAL_R_CheekInner"],
            };

            float fps = seq.FramesPerSecond > 1.0f ? seq.FramesPerSecond : 30.0f;
            int numFrames = Math.Max(1, seq.NumFrames);
            float maxIdleDur = MathF.Min(seq.AnimEndTime > 0.1f ? seq.AnimEndTime : numFrames / fps, 16.0f);
            int step = Math.Max(1, (int)MathF.Round(fps / 15.0f));

            // Resolve active facial idle FloatCurves (either embedded in body idle or DefaultFaceIdle_Frontend_Add!)
            var idleOwnCurves = ExtractSequenceFloatCurves(idleAnim, out _);
            bool ownHasFace = idleOwnCurves.Any(kv =>
                (kv.Key.Contains("blink", StringComparison.OrdinalIgnoreCase)
                 || kv.Key.Contains("smile", StringComparison.OrdinalIgnoreCase)
                 || kv.Key.Contains("brow", StringComparison.OrdinalIgnoreCase))
                && kv.Value.Count > 0
                && kv.Value.Max(k => MathF.Abs(k.Value)) > 0.08f);
            var activeFaceCurves = ownHasFace ? idleOwnCurves : fallbackFaceCurves;
            float activeFaceLoopDur = ownHasFace ? 0f : fallbackFaceLoopDur;

            var sampleTimes = new List<(int Frame, float TimeSec)>();
            for (int f = 0; f < numFrames; f += step)
            {
                float tSec = f / fps;
                if (tSec > maxIdleDur + 0.001f) break;
                sampleTimes.Add((f, tSec));
            }
            if (sampleTimes.Count == 0) sampleTimes.Add((0, 0f));

            Dictionary<string, (FQuat DeltaRot, FVector DeltaPos)>[]? poseDeltasPerFrame = null;
            var poseDrivenBones = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (poseAsset is not null && activeFaceCurves is { Count: > 0 })
            {
                poseDeltasPerFrame = new Dictionary<string, (FQuat DeltaRot, FVector DeltaPos)>[sampleTimes.Count];
                for (int si = 0; si < sampleTimes.Count; si++)
                {
                    var dMap = EvaluatePoseAssetAtTime(poseAsset, activeFaceCurves, sampleTimes[si].TimeSec, activeFaceLoopDur);
                    poseDeltasPerFrame[si] = dMap;
                    foreach (var k in dMap.Keys) poseDrivenBones.Add(k);
                }
            }

            var animatedTargetNodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            for (int b = 0; b < boneCount; b++)
            {
                var track = seq.Tracks[b];
                var bName = boneInfos[b].Name.Text;
                bool isBody = IsSafeLobbyIdleBodyBone(bName);
                bool isFace = !isBody && IsFacialBoneName(bName);
                bool hasPose = poseDrivenBones.Contains(bName);
                if (!isBody && !isFace && !hasPose) continue;
                if (!track.HasKeys() && !hasPose) continue;

                NodeBuilder? targetNode = null;
                bool matchedExact = false;
                if (sharedBones.TryGetValue(bName, out var exactNode))
                {
                    targetNode = exactNode;
                    matchedExact = true;
                }
                else if ((isFace || hasPose) && facialAliases.TryGetValue(bName, out var aliases))
                {
                    foreach (var al in aliases)
                    {
                        if (sharedBones.TryGetValue(al, out var alNode))
                        {
                            targetNode = alNode;
                            break;
                        }
                    }
                }
                if (targetNode is null) continue;
                if (!animatedTargetNodes.Add(targetNode.Name)) continue;

                var basePose = bonePoses[b];
                var srcRestQ = ToGltfQuaternion(basePose.Rotation);
                var srcRestQInv = Quaternion.Inverse(srcRestQ);
                var tgtRestQ = targetNode.LocalTransform.Rotation;
                var tgtWorldRest = GetNodeWorldRotation(targetNode);
                var qAlign = Quaternion.Normalize(Quaternion.Inverse(tgtWorldRest) * srcWorldRest[b]);
                var qAlignInv = Quaternion.Inverse(qAlign);

                var rotCurve = (track.KeyQuat.Length > 0 || hasPose) ? targetNode.UseRotation(clipName) : null;
                bool isPelvis = bName.Equals("pelvis", StringComparison.OrdinalIgnoreCase);
                bool allowFacePos = hasPose && matchedExact;
                var posCurve = ((isPelvis && track.KeyPos.Length > 0) || allowFacePos) ? targetNode.UseTranslation(clipName) : null;
                var srcPelvisRestPos = (Vector3)Gltf.SwapYZ(basePose.Translation * UnitScale);
                var tgtRestPos = targetNode.LocalTransform.Translation;

                // Optional parallel mirror curves (Hello Neighbor arm chains)
                var mirrorTargets = new List<(NodeBuilder Node, Quaternion TgtRest, SharpGLTF.Animations.CurveBuilder<Quaternion> Curve, Quaternion? Prev)>();
                if (isBody && rotCurve is not null && parallelMirrors.TryGetValue(bName, out var mNames))
                {
                    foreach (var mn in mNames)
                    {
                        if (sharedBones.TryGetValue(mn, out var mNode))
                        {
                            mirrorTargets.Add((mNode, mNode.LocalTransform.Rotation, mNode.UseRotation(clipName), null));
                        }
                    }
                }

                Quaternion? prevQ = null;
                for (int si = 0; si < sampleTimes.Count; si++)
                {
                    var (f, tSec) = sampleTimes[si];
                    var q = basePose.Rotation;
                    var p = basePose.Translation;
                    var s = basePose.Scale3D;
                    if (track.HasKeys())
                        track.GetBoneTransform(f, numFrames, ref q, ref p, ref s);

                    FQuat poseDQ = FQuat.Identity;
                    FVector poseDP = FVector.ZeroVector;
                    bool hasFramePose = false;
                    if (hasPose && poseDeltasPerFrame is not null
                        && poseDeltasPerFrame[si].TryGetValue(bName, out var pd))
                    {
                        hasFramePose = true;
                        poseDQ = pd.DeltaRot;
                        poseDP = pd.DeltaPos;
                    }

                    if (rotCurve is not null)
                    {
                        var gq = ToGltfQuaternion(q);
                        Quaternion outQ;
                        if (isFace || hasPose)
                        {
                            // Compose PoseAsset facial delta cleanly in glTF space!
                            var qDelta = track.HasKeys()
                                ? ClampQuaternionAngle(Quaternion.Normalize(srcRestQInv * gq), 35f * MathF.PI / 180f)
                                : Quaternion.Identity;
                            var alignedDelta = Quaternion.Normalize(qAlign * qDelta * qAlignInv);
                            outQ = Quaternion.Normalize(tgtRestQ * alignedDelta);
                            if (hasFramePose)
                            {
                                var gPoseDQ = ClampQuaternionAngle(ToGltfQuaternion(poseDQ), 42f * MathF.PI / 180f);
                                if (!matchedExact)
                                    gPoseDQ = AlignPoseDeltaToTargetParent(gPoseDQ, bName, targetNode, poseAsset);
                                outQ = Quaternion.Normalize(gPoseDQ * outQ);
                            }
                        }
                        else
                        {
                            outQ = gq;
                        }

                        if (prevQ.HasValue && Quaternion.Dot(prevQ.Value, outQ) < 0f)
                            outQ = new Quaternion(-outQ.X, -outQ.Y, -outQ.Z, -outQ.W);
                        prevQ = outQ;
                        rotCurve.SetPoint(tSec, outQ);

                        for (int mi = 0; mi < mirrorTargets.Count; mi++)
                        {
                            var mt = mirrorTargets[mi];
                            var qDelta = Quaternion.Normalize(srcRestQInv * gq);
                            var mOut = Quaternion.Normalize(mt.TgtRest * qDelta);
                            if (mt.Prev.HasValue && Quaternion.Dot(mt.Prev.Value, mOut) < 0f)
                                mOut = new Quaternion(-mOut.X, -mOut.Y, -mOut.Z, -mOut.W);
                            mt.Curve.SetPoint(tSec, mOut);
                            mirrorTargets[mi] = (mt.Node, mt.TgtRest, mt.Curve, mOut);
                        }
                    }

                    if (posCurve is not null)
                    {
                        if (isPelvis)
                        {
                            var gp = (Vector3)Gltf.SwapYZ(p * UnitScale);
                            if (float.IsFinite(gp.X) && float.IsFinite(gp.Y) && float.IsFinite(gp.Z))
                            {
                                var delta = (gp - srcPelvisRestPos) * hipScale;
                                posCurve.SetPoint(tSec, tgtRestPos + delta);
                            }
                        }
                        else if (allowFacePos)
                        {
                            var gPoseDP = (Vector3)Gltf.SwapYZ(poseDP * UnitScale);
                            if (gPoseDP.Length() > 0.045f) gPoseDP = Vector3.Normalize(gPoseDP) * 0.045f;
                            if (float.IsFinite(gPoseDP.X) && float.IsFinite(gPoseDP.Y) && float.IsFinite(gPoseDP.Z))
                                posCurve.SetPoint(tSec, tgtRestPos + gPoseDP);
                            else
                                posCurve.SetPoint(tSec, tgtRestPos);
                        }
                    }
                }
            }

            // Emit PoseAsset facial idle animations for any facial bones NOT present in the body idle's skeleton tracks
            // (crucial because Female_Commando_Idle_01 / Male_commando_Idle_1 omit eyelid/eye/jaw tracks on many heads!)
            if (poseDeltasPerFrame is not null && poseDrivenBones.Count > 0)
            {
                foreach (var pBone in poseDrivenBones)
                {
                    NodeBuilder? targetNode = null;
                    bool matchedExact = false;
                    if (sharedBones.TryGetValue(pBone, out var exNode))
                    {
                        targetNode = exNode;
                        matchedExact = true;
                    }
                    else if (facialAliases.TryGetValue(pBone, out var aliases))
                    {
                        foreach (var al in aliases)
                        {
                            if (sharedBones.TryGetValue(al, out var alNode))
                            {
                                targetNode = alNode;
                                break;
                            }
                        }
                    }
                    if (targetNode is null) continue;
                    if (!animatedTargetNodes.Add(targetNode.Name)) continue;

                    var tgtRestQ = Quaternion.Normalize(targetNode.LocalTransform.Rotation);
                    var tgtRestP = targetNode.LocalTransform.Translation;
                    var rotCurve = targetNode.UseRotation(clipName);
                    var posCurve = matchedExact ? targetNode.UseTranslation(clipName) : null;
                    Quaternion? prevQ = null;

                    for (int si = 0; si < sampleTimes.Count; si++)
                    {
                        float tSec = sampleTimes[si].TimeSec;
                        Quaternion outQ = tgtRestQ;
                        Vector3 outP = tgtRestP;
                        if (poseDeltasPerFrame[si].TryGetValue(pBone, out var pd))
                        {
                            var gDQ = ClampQuaternionAngle(ToGltfQuaternion(pd.DeltaRot), 42f * MathF.PI / 180f);
                            if (!matchedExact)
                                gDQ = AlignPoseDeltaToTargetParent(gDQ, pBone, targetNode, poseAsset);
                            outQ = Quaternion.Normalize(gDQ * tgtRestQ);
                            if (posCurve is not null)
                            {
                                var gDP = (Vector3)Gltf.SwapYZ(pd.DeltaPos * UnitScale);
                                if (gDP.Length() > 0.045f) gDP = Vector3.Normalize(gDP) * 0.045f;
                                if (float.IsFinite(gDP.X) && float.IsFinite(gDP.Y) && float.IsFinite(gDP.Z))
                                    outP = tgtRestP + gDP;
                            }
                        }
                        if (prevQ.HasValue && Quaternion.Dot(prevQ.Value, outQ) < 0f)
                            outQ = new Quaternion(-outQ.X, -outQ.Y, -outQ.Z, -outQ.W);
                        prevQ = outQ;
                        rotCurve.SetPoint(tSec, outQ);
                        posCurve?.SetPoint(tSec, outP);
                    }
                }
            }
        }
        catch
        {
            // Never fail skin mesh export if an optional lobby idle montage cannot be decoded
        }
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

                // Cel-shaded Fortnite UE5 materials define BOTH `Color_Lit_Map` (*_CL) and `Color_Shaded_Map` (*_CS).
                // CUE4Parse assigns both equal priority (80), causing the darker shadow map (*_CS) to overwrite *_CL!
                // Always prefer `Color_Lit_Map` when present so cel-shaded cosmetics display true bright colors.
                if (mat is UMaterialInstanceConstant celMic)
                {
                    TryApplyCelShadedLitMap(celMic, builder, options);
                }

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
                    else if (lowerMatName.Contains("glass") || lowerMatName.Contains("dome") || lowerMatName.Contains("visor"))
                    {
                        builder.WithBaseColor(new Vector4(0.86f, 0.94f, 1.0f, 0.22f))
                            .WithMetallicRoughness(0.05f, 0.06f)
                            .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
                    }
                }

                // Apply VariantMaterialParams overrides (colors / textures / emissives / custom color masks)
                if (patch is not null)
                {
                    ApplyMaterialParamPatch(builder, mat, patch, options);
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
                                || pName == "color" || pName.Contains("blade")
                                || pName.Contains("backheadcolor") || pName.Contains("innercolor")
                                || pName.Contains("graffiti_outline_color") || pName.Contains("graffiti_spray_color")))
                        {
                            float r = MathF.Pow(Math.Clamp(lc.R, 0f, 1f), 1f / 2.2f);
                            float g = MathF.Pow(Math.Clamp(lc.G, 0f, 1f), 1f / 2.2f);
                            float b = MathF.Pow(Math.Clamp(lc.B, 0f, 1f), 1f / 2.2f);
                            // Skip default neutral pure-white tint unless it's clearly colored/darkened
                            if (r < 0.96f || g < 0.96f || b < 0.96f)
                            {
                                bool isSlurp = pName.Contains("backheadcolor") || pName.Contains("innercolor");
                                builder.WithBaseColor(new Vector4(r, g, b, isSlurp ? 0.88f : 1f));
                                if (isSlurp)
                                {
                                    builder.WithMetallicRoughness(0.05f, 0.14f)
                                        .WithEmissive(new Vector3(r, g, b), 0.35f)
                                        .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
                                }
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

    private static void CollectMaterialInstanceChainParams(
        UMaterialInterface? startMat,
        Dictionary<string, UTexture> texParams,
        Dictionary<string, FLinearColor> vecParams,
        Dictionary<string, float> scalarParams)
    {
        var chain = new List<UMaterialInstanceConstant>();
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        UMaterialInterface? cur = startMat;
        for (int depth = 0; depth < 6 && cur is not null; depth++)
        {
            if (!visited.Add(cur.GetPathName())) break;
            if (cur is UMaterialInstanceConstant mic)
            {
                chain.Add(mic);
                if (mic.Parent is not null && !mic.Parent.IsNull && mic.Parent.TryLoad<UMaterialInterface>(out var parentMat))
                    cur = parentMat;
                else
                    break;
            }
            else break;
        }
        chain.Reverse(); // Parent first, child overrides last

        foreach (var mic in chain)
        {
            if (mic.TextureParameterValues is not null)
            {
                foreach (var tp in mic.TextureParameterValues)
                {
                    var key = tp.ParameterInfo?.Name.Text ?? tp.Name ?? "";
                    if (string.IsNullOrWhiteSpace(key) || tp.ParameterValue is null) continue;
                    try
                    {
                        var loaded = tp.ParameterValue.Load();
                        if (loaded is UTexture tex)
                            texParams[key] = tex;
                    }
                    catch { }
                }
            }
            if (mic.VectorParameterValues is not null)
            {
                foreach (var vp in mic.VectorParameterValues)
                {
                    var key = vp.ParameterInfo?.Name.Text ?? vp.Name ?? "";
                    if (!string.IsNullOrWhiteSpace(key) && vp.ParameterValue.HasValue)
                        vecParams[key] = vp.ParameterValue.Value;
                }
            }
            if (mic.ScalarParameterValues is not null)
            {
                foreach (var sp in mic.ScalarParameterValues)
                {
                    var key = sp.ParameterInfo?.Name.Text ?? sp.Name ?? "";
                    if (!string.IsNullOrWhiteSpace(key))
                        scalarParams[key] = sp.ParameterValue;
                }
            }
        }
    }

    private static void TryApplyCelShadedLitMap(
        UMaterialInstanceConstant mat,
        MaterialBuilder builder,
        ExportOptions options)
    {
        try
        {
            var texParams = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
            var vecParams = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
            var scalarParams = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
            CollectMaterialInstanceChainParams(mat, texParams, vecParams, scalarParams);

            UTexture? litTex = null;
            foreach (var key in new[] { "Color_Lit_Map", "ColorLitMap", "Lit_Map", "Cel_Color_Lit" })
            {
                if (texParams.TryGetValue(key, out var found))
                {
                    litTex = found;
                    break;
                }
            }
            if (litTex is null) return;

            var png = MaterialTextureConverter.Encode(new FMaterialTexture(litTex), options);
            if (png is { Length: > 0 })
            {
                ImageBuilder img = png;
                img.Name = litTex.Name;
                builder.WithChannelImage(KnownChannel.BaseColor, img);
            }
        }
        catch { }
    }
    private static int DetectFlipbookGridSize(Image<Rgba32> img, int defaultSize)
    {
        int w = img.Width;
        int h = img.Height;
        if (w < 64 || h < 64) return defaultSize;

        // Test 4x4, 3x3, 2x2 — prefer the largest grid whose dividing gutters are practically empty!
        int bestN = defaultSize;
        double bestAvg = double.MaxValue;
        foreach (int n in new[] { 4, 3, 2 })
        {
            double alphaSum = 0;
            int samples = 0;
            for (int k = 1; k < n; k++)
            {
                int gx = Math.Clamp((int)(w * (k / (double)n)), 0, w - 1);
                int gy = Math.Clamp((int)(h * (k / (double)n)), 0, h - 1);
                for (int s = 0; s < h; s += 4)
                {
                    alphaSum += img[gx, s].A;
                    samples++;
                }
                for (int s = 0; s < w; s += 4)
                {
                    alphaSum += img[s, gy].A;
                    samples++;
                }
            }
            double avg = samples > 0 ? alphaSum / samples : 255.0;
            if (avg < 2.0) return n; // Clean empty gutter!
            if (avg < bestAvg)
            {
                bestAvg = avg;
                bestN = n;
            }
        }
        return bestN;
    }

    private static Rgba32 SampleBilinear(Image<Rgba32> img, float u, float v)
    {
        if (u < 0f || u > 1f || v < 0f || v > 1f) return default;
        float fx = u * (img.Width - 1);
        float fy = v * (img.Height - 1);
        int x0 = Math.Clamp((int)MathF.Floor(fx), 0, img.Width - 1);
        int y0 = Math.Clamp((int)MathF.Floor(fy), 0, img.Height - 1);
        int x1 = Math.Min(x0 + 1, img.Width - 1);
        int y1 = Math.Min(y0 + 1, img.Height - 1);
        float tx = fx - x0;
        float ty = fy - y0;

        var c00 = img[x0, y0];
        var c10 = img[x1, y0];
        var c01 = img[x0, y1];
        var c11 = img[x1, y1];

        float w00 = (1f - tx) * (1f - ty);
        float w10 = tx * (1f - ty);
        float w01 = (1f - tx) * ty;
        float w11 = tx * ty;

        return new Rgba32(
            (byte)Math.Clamp(c00.R * w00 + c10.R * w10 + c01.R * w01 + c11.R * w11, 0, 255),
            (byte)Math.Clamp(c00.G * w00 + c10.G * w10 + c01.G * w01 + c11.G * w11, 0, 255),
            (byte)Math.Clamp(c00.B * w00 + c10.B * w10 + c01.B * w01 + c11.B * w11, 0, 255),
            (byte)Math.Clamp(c00.A * w00 + c10.A * w10 + c01.A * w01 + c11.A * w11, 0, 255)
        );
    }

    private static Rgba32 AlphaBlend(Rgba32 dst, Rgba32 src)
    {
        if (src.A == 0) return dst;
        if (src.A == 255) return src;
        float sa = src.A / 255f;
        float da = 1f - sa;
        return new Rgba32(
            (byte)Math.Clamp(src.R * sa + dst.R * da, 0, 255),
            (byte)Math.Clamp(src.G * sa + dst.G * da, 0, 255),
            (byte)Math.Clamp(src.B * sa + dst.B * da, 0, 255),
            (byte)Math.Clamp(src.A + dst.A * da, 0, 255)
        );
    }

    private static (int Rows, int Cols) DetectFlipbookGridDimensions(Image<Rgba32> img, int defaultSize, bool treatWhiteAsBg, bool treatBlackAsBg)
    {
        int w = img.Width;
        int h = img.Height;
        if (w < 64 || h < 64) return (defaultSize, defaultSize);

        float PixelOpacity(Rgba32 p)
        {
            if (treatWhiteAsBg) return 255f - Math.Min(p.R, Math.Min(p.G, p.B));
            if (treatBlackAsBg) return Math.Max(p.R, Math.Max(p.G, p.B));
            return p.A;
        }

        int DetectAxis(int length, bool horizontal)
        {
            int bestN = defaultSize;
            double bestAvg = double.MaxValue;
            foreach (int n in new[] { 4, 3, 2 })
            {
                double sum = 0;
                int samples = 0;
                for (int k = 1; k < n; k++)
                {
                    int g = Math.Clamp((int)(length * (k / (double)n)), 0, length - 1);
                    int otherLen = horizontal ? h : w;
                    for (int s = 0; s < otherLen; s += 4)
                    {
                        var p = horizontal ? img[g, s] : img[s, g];
                        sum += PixelOpacity(p);
                        samples++;
                    }
                }
                double avg = samples > 0 ? sum / samples : 255.0;
                if (avg < 3.0) return n;
                if (avg < bestAvg) { bestAvg = avg; bestN = n; }
            }
            return bestN;
        }

        int cols = DetectAxis(w, horizontal: true);
        int rows = DetectAxis(h, horizontal: false);
        // Paired-eye square sheets have a vertical gap down x = w/2 (between L & R eyes of middle column),
        // which can fool the horizontal detector into returning cols=2 on a 3x3 sheet (e.g. BirthMitten).
        if (w == h && cols < rows) cols = rows;
        return (rows, cols);
    }

    private static bool IsPairedEyeFlipbookCell(
        Image<Rgba32> sheet,
        int rows,
        int cols,
        int cellIdx,
        bool treatWhiteAsBg,
        bool treatBlackAsBg)
    {
        int col = cellIdx % Math.Max(1, cols);
        int row = (cellIdx / Math.Max(1, cols)) % Math.Max(1, rows);
        int cw = Math.Max(1, sheet.Width / Math.Max(1, cols));
        int ch = Math.Max(1, sheet.Height / Math.Max(1, rows));
        int ox = col * cw;
        int oy = row * ch;

        float PixOp(Rgba32 p)
        {
            if (treatWhiteAsBg) return (255f - Math.Min(p.R, Math.Min(p.G, p.B))) / 255f;
            if (treatBlackAsBg) return Math.Max(p.R, Math.Max(p.G, p.B)) / 255f;
            return p.A / 255f;
        }

        int leftHits = 0, midHits = 0, rightHits = 0;
        int stepX = Math.Max(1, cw / 48);
        int stepY = Math.Max(1, ch / 48);
        for (int y = 0; y < ch; y += stepY)
        {
            for (int x = 0; x < cw; x += stepX)
            {
                float op = PixOp(sheet[Math.Min(ox + x, sheet.Width - 1), Math.Min(oy + y, sheet.Height - 1)]);
                if (op < 0.25f) continue;
                float nx = (x + 0.5f) / cw;
                if (nx < 0.43f) leftHits++;
                else if (nx > 0.57f) rightHits++;
                else midHits++;
            }
        }
        return leftHits >= 6 && rightHits >= 6 && midHits < Math.Min(leftHits, rightHits) * 0.25f;
    }

    private static float MeasureCellCoverage(
        Image<Rgba32> sheet,
        int rows,
        int cols,
        int cellIdx,
        bool treatWhiteAsBg,
        bool treatBlackAsBg)
    {
        int col = cellIdx % Math.Max(1, cols);
        int row = (cellIdx / Math.Max(1, cols)) % Math.Max(1, rows);
        int cw = Math.Max(1, sheet.Width / Math.Max(1, cols));
        int ch = Math.Max(1, sheet.Height / Math.Max(1, rows));
        int ox = col * cw;
        int oy = row * ch;
        int hits = 0, total = 0;
        int stepX = Math.Max(1, cw / 32);
        int stepY = Math.Max(1, ch / 32);
        for (int y = 0; y < ch; y += stepY)
        {
            for (int x = 0; x < cw; x += stepX)
            {
                var p = sheet[Math.Min(ox + x, sheet.Width - 1), Math.Min(oy + y, sheet.Height - 1)];
                float op = treatWhiteAsBg ? (255f - Math.Min(p.R, Math.Min(p.G, p.B))) / 255f
                    : treatBlackAsBg ? Math.Max(p.R, Math.Max(p.G, p.B)) / 255f
                    : p.A / 255f;
                if (op > 0.22f) hits++;
                total++;
            }
        }
        return total > 0 ? hits / (float)total : 0f;
    }

    private static void ClassifySheetBackground(Image<Rgba32> img, out bool treatWhiteAsBg, out bool treatBlackAsBg)
    {
        treatWhiteAsBg = false;
        treatBlackAsBg = false;
        // Check if image actually uses an alpha channel (sample border & interior)
        int minAlpha = 255;
        int stepX = Math.Max(1, img.Width / 24);
        int stepY = Math.Max(1, img.Height / 24);
        for (int y = 0; y < img.Height; y += stepY)
        {
            for (int x = 0; x < img.Width; x += stepX)
            {
                if (img[x, y].A < minAlpha) minAlpha = img[x, y].A;
            }
        }
        if (minAlpha < 235) return; // Has genuine alpha transparency!

        // Opaque sheet: check four corners to detect white-background vs black-background additive sheets
        Rgba32[] corners =
        [
            img[0, 0],
            img[img.Width - 1, 0],
            img[0, img.Height - 1],
            img[img.Width - 1, img.Height - 1],
        ];
        float avgCornerLum = corners.Average(c => (0.299f * c.R + 0.587f * c.G + 0.114f * c.B) / 255f);
        if (avgCornerLum > 0.90f) treatWhiteAsBg = true;
        else if (avgCornerLum < 0.08f) treatBlackAsBg = true;
    }

    /// <summary>
    /// Bakes Fortnite UE5 2D Flipbook Face layers (both legacy FB_* and UE5 Companion Flipbook.*),
    /// 2-eye UV1 PupilMaps (EyeAnimation.PupilMap / PupilMap / procedural SDF pupils),
    /// and 3D ToonFE vertex-color eyes directly onto BaseColor (UV0) using exact triangle UV0->UV1 mapping.
    /// Fixes blank faces/eyes on both cartoon skins (Alastor, Charlie, Vaggie) and ALL Sidekick/Pet shaders
    /// (Elf on the Shelf, Tails, Squanchy, Chopper, Morgana, PAC-MAN, Boba, RoboKitty, Rigby, Towelie, etc.).
    /// </summary>
    private static void TryBakeFlipbookFaceOntoMaterial<TVertex>(
        UMaterialInterface? rawMat,
        MaterialBuilder matBuilder,
        MeshLodDto<TVertex> lod,
        MeshSectionDto section,
        ExportOptions options) where TVertex : struct, IMeshVertex
    {
        if (rawMat is not UMaterialInstanceConstant || lod.ExtraUvs.Length == 0) return;

        // Avoid re-baking the same cached MaterialBuilder twice
        var existingImg = matBuilder.GetChannel(KnownChannel.BaseColor)?.Texture?.PrimaryImage;
        if (existingImg is not null && existingImg.Name is { } en
            && (en.EndsWith("_BakedFace", StringComparison.Ordinal) || en.EndsWith("_BakedEye", StringComparison.Ordinal)))
            return;

        try
        {
            var texParams = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
            var vecParams = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
            var scalarParams = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
            CollectMaterialInstanceChainParams(rawMat, texParams, vecParams, scalarParams);

            // Never bake inherited parent flipbook mouths/eyes onto dedicated Sprite _Unlit eye/glow meshes
            // (e.g. MI_Sprite_Assassin_Unlit) which would stamp a giant blue smile across the glowing eyes!
            if (rawMat.Name.Contains("_Sprite_", StringComparison.OrdinalIgnoreCase)
                && rawMat.Name.Contains("_Unlit", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            bool isDotFlipbookEye = false;
            UTexture? eyeTex = null;
            if (texParams.TryGetValue("FB_EyeFlipbookTexture", out var fbEyeTex))
            {
                eyeTex = fbEyeTex;
            }
            else if (texParams.TryGetValue("Flipbook.EyesTexture", out var dotEyeTex))
            {
                eyeTex = dotEyeTex;
                isDotFlipbookEye = true;
            }
            else if (texParams.TryGetValue("Flipbook", out var genericFbTex))
            {
                eyeTex = genericFbTex;
                isDotFlipbookEye = true;
            }

            bool isDotFlipbookBrow = false;
            UTexture? browTex = null;
            if (texParams.TryGetValue("FB_BrowTexture", out var fbBrowTex))
            {
                browTex = fbBrowTex;
            }
            else if (texParams.TryGetValue("Flipbook.BrowsTexture", out var dotBrowTex))
            {
                // Skip if BrowsTexture reuses EyesTexture (e.g. TapiTime) or uses LocalPosition projection (e.g. PrankCarbon)
                bool usesLocalPosBrows = scalarParams.ContainsKey("Flipbook.BrowsLocalPositionGlobalScale");
                if (!usesLocalPosBrows && (eyeTex is null || !dotBrowTex.Name.Equals(eyeTex.Name, StringComparison.OrdinalIgnoreCase)))
                {
                    browTex = dotBrowTex;
                    isDotFlipbookBrow = true;
                }
            }

            bool isDotFlipbookMouth = false;
            UTexture? mouthTex = null;
            if (texParams.TryGetValue("FB_MouthFlipbookTexture", out var fbMouthTex))
            {
                mouthTex = fbMouthTex;
            }
            else if (texParams.TryGetValue("Flipbook.MouthTexture", out var dotMouthTex))
            {
                mouthTex = dotMouthTex;
                isDotFlipbookMouth = true;
            }

            UTexture? pupilTex = null;
            bool hasEyeAnimPupil = false;
            if (texParams.TryGetValue("EyeAnimation.PupilMap", out var eaPupil))
            {
                pupilTex = eaPupil;
                hasEyeAnimPupil = true;
            }
            else if (texParams.TryGetValue("PupilMap", out var stdPupil))
            {
                pupilTex = stdPupil;
            }

            UTexture? eyeMaskTex = null;
            if (texParams.TryGetValue("EyeAnimation.EyeMask", out var eaMask) && !eaMask.Name.Contains("WhiteMask", StringComparison.OrdinalIgnoreCase))
                eyeMaskTex = eaMask;
            else if (texParams.TryGetValue("EyeMask", out var emTex) && !emTex.Name.Contains("WhiteMask", StringComparison.OrdinalIgnoreCase))
                eyeMaskTex = emTex;
            else if (hasEyeAnimPupil && texParams.TryGetValue("FX2", out var fx2Mask))
                eyeMaskTex = fx2Mask;

            bool hasEyeballColor = vecParams.TryGetValue("Eyeball_Color", out var eyeballLin);
            bool hasPupilColor = vecParams.TryGetValue("Pupil_Color", out var pupilLin);
            bool hasProceduralUv1PupilParams = !hasEyeballColor && eyeTex is null
                && (scalarParams.ContainsKey("PupilMap_Scale")
                    || scalarParams.ContainsKey("EyeAnimation.PupilMap_Scale")
                    || scalarParams.ContainsKey("Pupil_DF_LineHardness"));

            // Check UV1 tile layout on this section (detects 2-eye UV1 tiles u0_v0 + u1_v0, plus u2_v0 mouth tile!)
            var extraUv1 = lod.ExtraUvs[0];
            int countTile0 = 0, countTile1 = 0, countTile2 = 0;
            for (int f = 0; f < section.NumFaces; f++)
            {
                int i0 = (int)lod.Indices[section.FirstIndex + f * 3 + 0];
                int i1 = (int)lod.Indices[section.FirstIndex + f * 3 + 1];
                int i2 = (int)lod.Indices[section.FirstIndex + f * 3 + 2];
                var e0 = (Vector2)extraUv1[i0];
                var e1 = (Vector2)extraUv1[i1];
                var e2 = (Vector2)extraUv1[i2];
                float avgU = (e0.X + e1.X + e2.X) / 3f;
                float avgV = (e0.Y + e1.Y + e2.Y) / 3f;
                if (avgV < -0.02f || avgV > 1.02f) continue;
                if (MathF.Abs(avgU) < 0.002f && MathF.Abs(avgV) < 0.002f) continue;
                if (avgU >= 0f && avgU < 1.0f) countTile0++;
                else if (avgU >= 1.0f && avgU < 2.0f) countTile1++;
                else if (avgU >= 2.0f && avgU < 3.0f) countTile2++;
            }

            bool hasTwoEyeTiles = countTile0 >= 12 && countTile1 >= 12;
            bool hasAnyUv1Tiles = countTile0 > 0 || countTile1 > 0 || countTile2 > 0;
            // When two eye tiles exist (u0_v0 + u1_v0) AND EyeAnimation.PupilMap is set, Flipbook.EyesTexture
            // is an alternate emote eye override (e.g. TrotUdon), NOT a base face overlay!
            bool bakeTwoTilePupils = hasTwoEyeTiles && (pupilTex is not null || hasProceduralUv1PupilParams);
            if (bakeTwoTilePupils && isDotFlipbookEye)
            {
                eyeTex = null;
                isDotFlipbookEye = false;
            }

            // Skip UV1-based flipbook baking on sections whose UV1 is completely empty/zero (e.g. MI_SkipAbate_Eye inheriting M_MED_Banana_Body)
            if (!hasAnyUv1Tiles && !hasEyeballColor)
                return;

            if (eyeTex is null && mouthTex is null && browTex is null && !hasEyeballColor && !bakeTwoTilePupils)
                return;

            byte[]? basePng = null;
            if (texParams.TryGetValue("Color_Lit_Map", out var litTex))
                basePng = MaterialTextureConverter.Encode(new FMaterialTexture(litTex), options);
            else if (texParams.TryGetValue("Color_Shaded_Map", out var shadedTex))
                basePng = MaterialTextureConverter.Encode(new FMaterialTexture(shadedTex), options);
            else
                basePng = matBuilder.GetChannel(KnownChannel.BaseColor)?.Texture?.PrimaryImage?.Content.Content.ToArray();

            if (basePng is null || basePng.Length == 0) return;

            static Image<Rgba32>? DecodeTex(UTexture? t, ExportOptions opts)
            {
                if (t is null) return null;
                var bytes = MaterialTextureConverter.Encode(new FMaterialTexture(t), opts);
                if (bytes is null || bytes.Length == 0) return null;
                return SixLabors.ImageSharp.Image.Load<Rgba32>(bytes);
            }

            static byte LinToSrgbByte(float c)
            {
                c = Math.Clamp(c, 0f, 1f);
                float s = c <= 0.0031308f ? 12.92f * c : 1.055f * MathF.Pow(c, 1f / 2.4f) - 0.055f;
                return (byte)Math.Clamp(MathF.Round(s * 255f), 0, 255);
            }

            using var baseImg = SixLabors.ImageSharp.Image.Load<Rgba32>(basePng);
            // Upscale tiny solid base textures (e.g. RoboKitty 8x8 T_SimpleBlack) so baked flipbook face is crisp!
            // Never classify full-size character diffuse maps (e.g. Peely BananaFaces on 1024x1024 body diffuse) as RoboScreen!
            bool isBananaFlipbook = eyeTex is not null && eyeTex.Name.Contains("BananaFaces", StringComparison.OrdinalIgnoreCase);
            bool isRoboScreen = texParams.ContainsKey("Flipbook")
                && !texParams.ContainsKey("Flipbook.EyesTexture")
                && !isBananaFlipbook
                && (baseImg.Width <= 64 && baseImg.Height <= 64);
            if (baseImg.Width < 512 || baseImg.Height < 512)
            {
                baseImg.Mutate(x => x.Resize(512, 512));
                if (isRoboScreen)
                {
                    // T_SimpleBlack can decode with transparent alpha in CUE4Parse; fill opaque glossy black visor screen
                    for (int py = 0; py < baseImg.Height; py++)
                        for (int px = 0; px < baseImg.Width; px++)
                            baseImg[px, py] = new Rgba32(8, 10, 14, 255);
                }
            }

            using var eyeImg = DecodeTex(eyeTex, options);
            using var browImg = DecodeTex(browTex, options);
            using var mouthImg = DecodeTex(mouthTex, options);
            using var pupilImg = DecodeTex(pupilTex, options);
            using var eyeMaskImg = DecodeTex(eyeMaskTex, options);

            float GetS(string k, float def) => scalarParams.TryGetValue(k, out var v) && float.IsFinite(v) ? v : def;

            bool hasEmissiveFlipbook = !isBananaFlipbook
                && (GetS("Flipbook.ApplyEmissive", 0f) > 0.5f || (vecParams.ContainsKey("FlipbookTint") && isRoboScreen))
                && eyeImg is not null;
            Vector3 emissiveTintSrgb = Vector3.One;
            if (vecParams.TryGetValue("FlipbookTint", out var fbTintRaw))
            {
                float maxC = MathF.Max(1f, MathF.Max(fbTintRaw.R, MathF.Max(fbTintRaw.G, fbTintRaw.B)));
                emissiveTintSrgb = new Vector3(
                    MathF.Pow(Math.Clamp(fbTintRaw.R / maxC, 0f, 1f), 1f / 2.2f),
                    MathF.Pow(Math.Clamp(fbTintRaw.G / maxC, 0f, 1f), 1f / 2.2f),
                    MathF.Pow(Math.Clamp(fbTintRaw.B / maxC, 0f, 1f), 1f / 2.2f)
                );
            }
            else if (vecParams.TryGetValue("EyeTintColor", out var eyeTintRaw))
            {
                emissiveTintSrgb = new Vector3(
                    MathF.Pow(Math.Clamp(eyeTintRaw.R, 0f, 1f), 1f / 2.2f),
                    MathF.Pow(Math.Clamp(eyeTintRaw.G, 0f, 1f), 1f / 2.2f),
                    MathF.Pow(Math.Clamp(eyeTintRaw.B, 0f, 1f), 1f / 2.2f)
                );
            }

            // 1. Build crisp 1024x1024 UV1 face overlay (and separate u2_v0 mouth overlay when mouth lives on tile 2!)
            const int Uv1Size = 1024;
            using var faceUv1 = new Image<Rgba32>(Uv1Size, Uv1Size);
            using var mouthTile2Uv1 = (countTile2 >= 12 && mouthImg is not null) ? new Image<Rgba32>(Uv1Size, Uv1Size) : null;
            bool hasFaceOverlay = false;

            void StampCellEx(
                Image<Rgba32> targetCanvas,
                Image<Rgba32> sheet,
                int rows,
                int cols,
                int cellIdx,
                float uCenter,
                float vCenter,
                float spanU,
                float spanV,
                bool mirrorX,
                bool flipY,
                bool treatWhiteAsBg,
                bool treatBlackAsBg,
                Vector3? additiveTint = null,
                Image<Rgba32>? chromaPupil = null)
            {
                rows = Math.Max(1, rows);
                cols = Math.Max(1, cols);
                int cCol = cellIdx % cols;
                int cRow = (cellIdx / cols) % rows;
                int cw = Math.Max(1, sheet.Width / cols);
                int ch = Math.Max(1, sheet.Height / rows);

                // Pre-scan bright green sclera mask bbox in cell when replacing with PupilMap
                float gcx = 0.5f, gcy = 0.5f, gw = 0.25f, gh = 0.25f;
                if (chromaPupil is not null)
                {
                    int minGx = cw, maxGx = 0, minGy = ch, maxGy = 0;
                    int ox = cCol * cw;
                    int oy = cRow * ch;
                    for (int y = 0; y < ch; y++)
                    {
                        for (int x = 0; x < cw; x++)
                        {
                            var px = sheet[Math.Min(ox + x, sheet.Width - 1), Math.Min(oy + y, sheet.Height - 1)];
                            if (px.A > 128 && px.G > 140 && px.G > px.R * 1.4f && px.G > px.B * 1.4f)
                            {
                                if (x < minGx) minGx = x;
                                if (x > maxGx) maxGx = x;
                                if (y < minGy) minGy = y;
                                if (y > maxGy) maxGy = y;
                            }
                        }
                    }
                    if (maxGx > minGx && maxGy > minGy)
                    {
                        gcx = (minGx + maxGx) * 0.5f / cw;
                        gcy = (minGy + maxGy) * 0.5f / ch;
                        gw = MathF.Max(0.05f, (maxGx - minGx) / (float)cw);
                        gh = MathF.Max(0.05f, (maxGy - minGy) / (float)ch);
                    }
                }

                int xStart = Math.Clamp((int)MathF.Floor((uCenter - spanU * 0.5f) * Uv1Size), 0, Uv1Size - 1);
                int xEnd = Math.Clamp((int)MathF.Ceiling((uCenter + spanU * 0.5f) * Uv1Size), 0, Uv1Size - 1);
                int yStart = Math.Clamp((int)MathF.Floor((vCenter - spanV * 0.5f) * Uv1Size), 0, Uv1Size - 1);
                int yEnd = Math.Clamp((int)MathF.Ceiling((vCenter + spanV * 0.5f) * Uv1Size), 0, Uv1Size - 1);

                for (int py = yStart; py <= yEnd; py++)
                {
                    float v = (py + 0.5f) / Uv1Size;
                    float localV = (v - vCenter) / MathF.Max(spanV, 0.01f) + 0.5f;
                    if (flipY) localV = 1f - localV;
                    if (localV < 0f || localV > 1f) continue;

                    for (int px = xStart; px <= xEnd; px++)
                    {
                        float u = (px + 0.5f) / Uv1Size;
                        float localU = (u - uCenter) / MathF.Max(spanU, 0.01f) + 0.5f;
                        if (mirrorX) localU = 1f - localU;
                        if (localU < 0f || localU > 1f) continue;

                        float sheetU = (cCol + localU) / cols;
                        float sheetV = (cRow + localV) / rows;
                        var sampled = SampleBilinear(sheet, sheetU, sheetV);

                        if (treatWhiteAsBg)
                        {
                            float minRgb = Math.Min(sampled.R, Math.Min(sampled.G, sampled.B)) / 255f;
                            byte a = (byte)Math.Clamp((1f - minRgb) * 2.5f * 255f, 0f, 255f);
                            sampled = new Rgba32(sampled.R, sampled.G, sampled.B, a);
                        }
                        else if (treatBlackAsBg)
                        {
                            float maxRgb = Math.Max(sampled.R, Math.Max(sampled.G, sampled.B)) / 255f;
                            byte a = (byte)Math.Clamp(maxRgb * 255f, 0f, 255f);
                            if (additiveTint.HasValue)
                            {
                                var t = additiveTint.Value;
                                sampled = new Rgba32(
                                    (byte)Math.Clamp(maxRgb * t.X * 255f, 0f, 255f),
                                    (byte)Math.Clamp(maxRgb * t.Y * 255f, 0f, 255f),
                                    (byte)Math.Clamp(maxRgb * t.Z * 255f, 0f, 255f),
                                    a
                                );
                            }
                            else
                            {
                                sampled = new Rgba32(sampled.R, sampled.G, sampled.B, a);
                            }
                        }

                        if (sampled.A < 8) continue;

                        // Replace green sclera chroma-key with PupilMap!
                        if (chromaPupil is not null
                            && sampled.A > 110
                            && sampled.G > 130
                            && sampled.G > sampled.R * 1.35f
                            && sampled.G > sampled.B * 1.35f)
                        {
                            float pu = (localU - gcx) / MathF.Max(gw * 1.12f, 0.05f) + 0.5f;
                            float pv = (localV - gcy) / MathF.Max(gh * 1.12f, 0.05f) + 0.5f;
                            var pCol = SampleBilinear(chromaPupil, Math.Clamp(pu, 0f, 1f), Math.Clamp(pv, 0f, 1f));
                            sampled = new Rgba32(pCol.R, pCol.G, pCol.B, sampled.A);
                        }

                        targetCanvas[px, py] = AlphaBlend(targetCanvas[px, py], sampled);
                    }
                }
            }

            if (eyeImg is not null)
            {
                ClassifySheetBackground(eyeImg, out bool wBg, out bool bBg);
                var (detRows, detCols) = DetectFlipbookGridDimensions(eyeImg, 3, wBg, bBg);
                float subImages = GetS("SubImages", 0f);
                int fallbackGrid = subImages >= 2f ? (int)MathF.Round(subImages) : detRows;
                int eyeRows = (int)MathF.Round(GetS(isDotFlipbookEye ? "Flipbook.EyesRowCount" : "FB_EyeRowCount", fallbackGrid));
                int eyeCols = (int)MathF.Round(GetS(isDotFlipbookEye ? "Flipbook.EyesColumnCount" : "FB_EyeColumnCount", subImages >= 2f ? fallbackGrid : detCols));
                eyeRows = Math.Clamp(eyeRows, 1, 8);
                eyeCols = Math.Clamp(eyeCols, 1, 8);

                int defaultEyeCell = 0;
                if (vecParams.TryGetValue(isDotFlipbookEye ? "Flipbook.EyesRemap_0-3" : "FB_EyeRemap_0-3", out var eyeRemap))
                    defaultEyeCell = Math.Clamp((int)MathF.Round(eyeRemap.R), 0, eyeRows * eyeCols - 1);
                // Peely BananaFaces (4x4): cell 0 is neutral smile; respect SubImages=4 and Flipbook scale/X/Y accurately!

                // If default cell is empty OR pure-white sclera without pupils when Pupil_Color is expected (e.g. Towelie!),
                // pick the first cell that contains genuine dark pupil pixels (e.g. Towelie cell 4: iconic purple lids + black pupils)!
                bool CellHasDarkPupils(int ci)
                {
                    int cCol = ci % Math.Max(1, eyeCols);
                    int cRow = (ci / Math.Max(1, eyeCols)) % Math.Max(1, eyeRows);
                    int cw = Math.Max(1, eyeImg.Width / Math.Max(1, eyeCols));
                    int ch = Math.Max(1, eyeImg.Height / Math.Max(1, eyeRows));
                    int ox = cCol * cw, oy = cRow * ch;
                    int dark = 0;
                    int sx = Math.Max(1, cw / 36), sy = Math.Max(1, ch / 36);
                    for (int y = 0; y < ch; y += sy)
                        for (int x = 0; x < cw; x += sx)
                        {
                            var p = eyeImg[Math.Min(ox + x, eyeImg.Width - 1), Math.Min(oy + y, eyeImg.Height - 1)];
                            if (p.A > 120 && (0.299f * p.R + 0.587f * p.G + 0.114f * p.B) < 65f) dark++;
                        }
                    return dark >= 4;
                }

                if (MeasureCellCoverage(eyeImg, eyeRows, eyeCols, defaultEyeCell, wBg, bBg) < 0.005f
                    || (hasPupilColor && pupilImg is null && !CellHasDarkPupils(defaultEyeCell)))
                {
                    int totalCells = eyeRows * eyeCols;
                    for (int ci = 0; ci < totalCells; ci++)
                    {
                        int probe = (ci + 4) % totalCells;
                        if (MeasureCellCoverage(eyeImg, eyeRows, eyeCols, probe, wBg, bBg) >= 0.015f
                            && (!hasPupilColor || CellHasDarkPupils(probe)))
                        {
                            defaultEyeCell = probe;
                            break;
                        }
                    }
                }

                float rawOffX = GetS(isDotFlipbookEye ? "Flipbook.EyesUVOffsetX" : "FB_EyeUVOffsetX", 0f);
                bool hasExplicitSingleEyeOffX = !isDotFlipbookEye && MathF.Abs(rawOffX) >= 0.05f;
                bool isPaired = isDotFlipbookEye
                    || !hasExplicitSingleEyeOffX
                    || IsPairedEyeFlipbookCell(eyeImg, eyeRows, eyeCols, defaultEyeCell, wBg, bBg);

                if (isPaired)
                {
                    float gScale = MathF.Abs(GetS(isDotFlipbookEye ? "Flipbook.EyesGlobalScale" : "FB_EyeUVScale",
                        GetS("Flipbook scale", 1.0f)));
                    if (gScale < 0.1f) gScale = 1.0f;
                    float rawSX = GetS(isDotFlipbookEye ? "Flipbook.EyesUVScaleX" : "FB_EyeUVScaleX", 1.0f);
                    float rawSY = GetS(isDotFlipbookEye ? "Flipbook.EyesUVScaleY" : "FB_EyeUVScaleY", 1.0f);
                    bool flipEyeY = rawSY < 0f;
                    float sx = MathF.Max(0.15f, MathF.Abs(rawSX));
                    float sy = MathF.Max(0.15f, MathF.Abs(rawSY));
                    float offX = GetS(isDotFlipbookEye ? "Flipbook.EyesUVOffsetX" : "FB_EyeUVOffsetX", GetS("Flipbook X", 0f));
                    float offY = GetS(isDotFlipbookEye ? "Flipbook.EyesUVOffsetY" : "FB_EyeUVOffsetY", GetS("Flipbook Y", 0f));

                    // Paired companion eye sheets map directly onto UV1 [0,1] via (uv - center) / scale
                    float spanU = Math.Clamp(gScale * sx, 0.25f, 1.05f);
                    float spanV = Math.Clamp(gScale * sy, 0.20f, 1.05f);
                    // When scale > 1.05 (like FillBandit FB_EyeUVScale=1.49 or BloomScar 1.175), clamp smoothly inside [0,1]
                    if (gScale * sx > 1.05f) spanU = Math.Clamp(1.0f / (gScale * sx * 0.85f), 0.35f, 0.96f);
                    if (gScale * sy > 1.05f) spanV = Math.Clamp(1.0f / (gScale * sy * 0.85f), 0.30f, 0.96f);

                    // Special case: RoboKitty (Flipbook=FaceShapes) uses Flipbook scale=0.58 on a 3x3 face card
                    if (isRoboScreen)
                    {
                        spanU = 0.92f;
                        spanV = 0.88f;
                        offX = 0f;
                        offY = 0f;
                    }

                    float uCenter = Math.Clamp(0.5f + offX, 0.15f, 0.85f);
                    float vCenter = Math.Clamp(0.5f - offY, 0.14f, 0.86f);

                    StampCellEx(
                        faceUv1, eyeImg, eyeRows, eyeCols, defaultEyeCell,
                        uCenter, vCenter, spanU, spanV,
                        mirrorX: false, flipY: flipEyeY,
                        treatWhiteAsBg: wBg, treatBlackAsBg: bBg,
                        additiveTint: hasEmissiveFlipbook ? emissiveTintSrgb : null,
                        chromaPupil: pupilImg);
                }
                else
                {
                    // Legacy single-eye sheet (Alastor / Hazbin Hotel style): stamp left + mirrored right
                    float eyeOffX = MathF.Max(GetS("FB_EyeUVOffsetX", 0.17f), 0.185f);
                    float eyeOffY = GetS("FB_EyeUVOffsetY", 0.03f);
                    float eyeS = MathF.Max(0.25f, GetS("FB_EyeUVScale", 0.90f));
                    float eyeSX = MathF.Max(0.25f, GetS("FB_EyeUVScaleX", 1.0f));
                    float eyeSY = MathF.Max(0.25f, GetS("FB_EyeUVScaleY", 1.0f));
                    float spanU = Math.Clamp(0.46f / (eyeS * eyeSX), 0.24f, 0.62f);
                    float spanV = Math.Clamp(0.50f / (eyeS * eyeSY), 0.26f, 0.64f);
                    StampCellEx(faceUv1, eyeImg, eyeRows, eyeCols, defaultEyeCell, 0.5f - eyeOffX, 0.5f - eyeOffY, spanU, spanV, mirrorX: false, flipY: false, wBg, bBg, null, pupilImg);
                    StampCellEx(faceUv1, eyeImg, eyeRows, eyeCols, defaultEyeCell, 0.5f + eyeOffX, 0.5f - eyeOffY, spanU, spanV, mirrorX: true, flipY: false, wBg, bBg, null, pupilImg);
                }
                hasFaceOverlay = true;
            }

            if (browImg is not null)
            {
                ClassifySheetBackground(browImg, out bool wBg, out bool bBg);
                var (detRows, detCols) = DetectFlipbookGridDimensions(browImg, 3, wBg, bBg);
                int browRows = Math.Clamp((int)MathF.Round(GetS(isDotFlipbookBrow ? "Flipbook.BrowsRowCount" : "FB_BrowRowCount", detRows)), 1, 8);
                int browCols = Math.Clamp((int)MathF.Round(GetS(isDotFlipbookBrow ? "Flipbook.BrowsColumnCount" : "FB_BrowColumnCount", detCols)), 1, 8);
                int defaultBrowCell = 0;
                if (vecParams.TryGetValue(isDotFlipbookBrow ? "Flipbook.BrowsRemap_0-3" : "FB_BrowRemap_0-3", out var browRemap))
                    defaultBrowCell = Math.Clamp((int)MathF.Round(browRemap.R), 0, browRows * browCols - 1);

                bool isPairedBrow = isDotFlipbookBrow || IsPairedEyeFlipbookCell(browImg, browRows, browCols, defaultBrowCell, wBg, bBg);
                if (isPairedBrow)
                {
                    float gScale = MathF.Abs(GetS(isDotFlipbookBrow ? "Flipbook.BrowsGlobalScale" : "FB_BrowUVScale", 1.0f));
                    if (gScale < 0.1f) gScale = 1.0f;
                    float rawSX = GetS(isDotFlipbookBrow ? "Flipbook.BrowsUVScaleX" : "FB_BrowUVScaleX", 1.0f);
                    float rawSY = GetS(isDotFlipbookBrow ? "Flipbook.BrowsUVScaleY" : "FB_BrowUVScaleY", 1.0f);
                    bool flipBrowY = rawSY < 0f;
                    float offX = GetS(isDotFlipbookBrow ? "Flipbook.BrowsUVOffsetX" : "FB_BrowUVOffsetX", 0f);
                    float offY = GetS(isDotFlipbookBrow ? "Flipbook.BrowsUVOffsetY" : "FB_BrowUVOffsetY", 0.20f);
                    float spanU = Math.Clamp(gScale * MathF.Abs(rawSX), 0.25f, 0.95f);
                    float spanV = Math.Clamp(gScale * MathF.Abs(rawSY), 0.18f, 0.85f);
                    StampCellEx(faceUv1, browImg, browRows, browCols, defaultBrowCell,
                        Math.Clamp(0.5f + offX, 0.15f, 0.85f),
                        Math.Clamp(0.5f - offY, 0.10f, 0.85f),
                        spanU, spanV, mirrorX: false, flipY: flipBrowY, wBg, bBg);
                }
                else
                {
                    float browOffX = MathF.Max(GetS("FB_BrowUVOffsetX", 0.16f), 0.18f);
                    float browOffY = GetS("FB_BrowUVOffsetY", 0.03f);
                    float browS = MathF.Max(0.25f, GetS("FB_BrowUVScale", 0.90f));
                    float browSX = MathF.Max(0.25f, GetS("FB_BrowUVScaleX", 0.85f));
                    float browSY = MathF.Max(0.25f, GetS("FB_BrowUVScaleY", 0.85f));
                    float spanU = Math.Clamp(0.42f / (browS * browSX), 0.18f, 0.60f);
                    float spanV = Math.Clamp(0.36f / (browS * browSY), 0.16f, 0.55f);
                    StampCellEx(faceUv1, browImg, browRows, browCols, defaultBrowCell, 0.5f - browOffX, 0.5f - browOffY - 0.075f, spanU, spanV, mirrorX: false, flipY: false, wBg, bBg);
                    StampCellEx(faceUv1, browImg, browRows, browCols, defaultBrowCell, 0.5f + browOffX, 0.5f - browOffY - 0.075f, spanU, spanV, mirrorX: true, flipY: false, wBg, bBg);
                }
                hasFaceOverlay = true;
            }

            // Determine if this material uses UDIM-shifted mouth UV1 (e.g. Charlie: head UV1.X in [-1,0] with FB_MouthUVOffsetX=1.0)
            float mouthRawOffX = GetS(isDotFlipbookMouth ? "Flipbook.MouthUVOffsetX" : "FB_MouthUVOffsetX", 0.0f);
            float mouthUdimShift = (!isDotFlipbookMouth && MathF.Abs(mouthRawOffX) >= 0.75f) ? MathF.Round(mouthRawOffX) : 0f;
            float mouthLocalOffX = mouthRawOffX - mouthUdimShift;

            if (mouthImg is not null)
            {
                ClassifySheetBackground(mouthImg, out bool wBg, out bool bBg);
                var (detRows, detCols) = DetectFlipbookGridDimensions(mouthImg, 4, wBg, bBg);
                int mouthRows = Math.Clamp((int)MathF.Round(GetS(isDotFlipbookMouth ? "Flipbook.MouthRowCount" : "FB_MouthRowCount", detRows)), 1, 8);
                int mouthCols = Math.Clamp((int)MathF.Round(GetS(isDotFlipbookMouth ? "Flipbook.MouthColumnCount" : "FB_MouthColumnCount", detCols)), 1, 8);
                int defaultMouthCell = 0;
                if (vecParams.TryGetValue(isDotFlipbookMouth ? "Flipbook.MouthRemap_0-3" : "FB_MouthRemap_0-3", out var mouthRemap))
                    defaultMouthCell = Math.Clamp((int)MathF.Round(mouthRemap.R), 0, mouthRows * mouthCols - 1);

                if (mouthTile2Uv1 is not null)
                {
                    // Mouth lives on dedicated UV1 tile u2_v0 (e.g. Tails Companion_SizeTribe)!
                    float rawOffX2 = GetS("Flipbook.MouthUVOffsetX", 0f);
                    float rawOffY2 = GetS("Flipbook.MouthUVOffsetY", 0f);
                    float gScale2 = MathF.Abs(GetS("Flipbook.MouthGlobalScale", 0.25f));
                    float spanU2 = Math.Clamp(gScale2 * 2.6f, 0.16f, 0.55f);
                    float spanV2 = Math.Clamp(gScale2 * 2.0f, 0.14f, 0.45f);
                    float uC2 = Math.Clamp(0.5f + rawOffX2, 0.12f, 0.88f);
                    float vC2 = Math.Clamp(0.5f - rawOffY2, 0.12f, 0.88f);
                    StampCellEx(mouthTile2Uv1, mouthImg, mouthRows, mouthCols, defaultMouthCell, uC2, vC2, spanU2, spanV2, mirrorX: false, flipY: false, wBg, bBg);
                }
                else if (isDotFlipbookMouth && !bakeTwoTilePupils)
                {
                    // Companion dot-notation Flipbook.MouthTexture on UV1 tile u0_v0 (BloomScar, ListDizzy, AvenuePole, TapiTime, ComicTabby)
                    float gScale = MathF.Abs(GetS("Flipbook.MouthGlobalScale", 1.0f));
                    if (gScale < 0.05f) gScale = 1.0f;
                    float rawSX = GetS("Flipbook.MouthUVScaleX", 1.0f);
                    float rawSY = GetS("Flipbook.MouthUVScaleY", 1.0f);
                    bool flipMouthY = rawSY < 0f;
                    float offY = GetS("Flipbook.MouthUVOffsetY", -0.18f);
                    float spanU = Math.Clamp(gScale * MathF.Abs(rawSX) * 0.65f, 0.22f, 0.86f);
                    float spanV = Math.Clamp(gScale * MathF.Abs(rawSY) * 0.65f, 0.18f, 0.82f);
                    float uC = Math.Clamp(0.5f + mouthLocalOffX, 0.15f, 0.85f);
                    float vC = eyeImg is not null
                        ? Math.Clamp(0.5f - offY, 0.20f, 0.86f)
                        : Math.Clamp(0.5f + (MathF.Abs(offY) < 0.30f ? offY : 0f), 0.22f, 0.78f);
                    StampCellEx(faceUv1, mouthImg, mouthRows, mouthCols, defaultMouthCell, uC, vC, spanU, spanV, mirrorX: false, flipY: flipMouthY, wBg, bBg);
                    hasFaceOverlay = true;
                }
                else if (!bakeTwoTilePupils)
                {
                    float mouthOffY = GetS("FB_MouthUVOffsetY", eyeImg is not null ? -0.28f : 0.08f);
                    float mouthS = MathF.Max(0.25f, GetS("FB_MouthUVScale", eyeImg is not null ? 0.72f : 0.80f));
                    float mouthSX = MathF.Max(0.25f, GetS("FB_MouthUVScaleX", eyeImg is not null ? 0.77f : 1.0f));
                    float mouthSY = MathF.Max(0.25f, GetS("FB_MouthUVScaleY", eyeImg is not null ? 0.62f : 1.0f));
                    float spanU = Math.Clamp((eyeImg is not null ? 0.36f : 0.60f) / (mouthS * mouthSX), 0.22f, 0.82f);
                    float spanV = Math.Clamp((eyeImg is not null ? 0.20f : 0.52f) / (mouthS * mouthSY), 0.16f, 0.72f);
                    float vCenter = eyeImg is not null ? (0.5f - mouthOffY) : (0.58f + mouthOffY);
                    StampCellEx(faceUv1, mouthImg, mouthRows, mouthCols, defaultMouthCell, 0.5f + mouthLocalOffX, Math.Clamp(vCenter, 0.15f, 0.85f), spanU, spanV, mirrorX: false, flipY: false, wBg, bBg);
                    hasFaceOverlay = true;
                }
            }

            // Prepare 3D vertex-color eyeball & pupil baking parameters (for M_SmoothGriffin_Parent skins: Charlie, Vaggie, etc.)
            bool bake3dEyes = eyeImg is null && hasEyeballColor;
            var eyeballRgba = bake3dEyes
                ? new Rgba32(LinToSrgbByte(eyeballLin.R), LinToSrgbByte(eyeballLin.G), LinToSrgbByte(eyeballLin.B), 255)
                : new Rgba32(252, 237, 174, 255);
            var pupilRgba = hasPupilColor
                ? new Rgba32(LinToSrgbByte(pupilLin.R), LinToSrgbByte(pupilLin.G), LinToSrgbByte(pupilLin.B), 255)
                : new Rgba32(220, 35, 45, 255);
            vecParams.TryGetValue("PupilOffset_L", out var pupilOffL);
            vecParams.TryGetValue("PupilOffset_R", out var pupilOffR);
            if (vecParams.TryGetValue("EyeAnimation.PupilOffset_L", out var eaOffL)) pupilOffL = eaOffL;
            if (vecParams.TryGetValue("EyeAnimation.PupilOffset_R", out var eaOffR)) pupilOffR = eaOffR;
            float pupilScale = Math.Clamp(GetS("EyeAnimation.PupilMap_Scale", GetS("PupilMap_Scale", 1.5f)), 0.3f, 5.0f);
            float pupilUvRatio = Math.Clamp(GetS("EyeAnimation.PupilMap_UV_Ratio", GetS("PupilMap_UV_Ratio", 1.0f)), 0.6f, 2.2f);
            bool pupilIs2x1 = pupilImg is not null && pupilImg.Width >= pupilImg.Height * 1.75;

            var hiddenBuckets = BuildHiddenToonBuckets(scalarParams, vecParams, out var hideMask);
            FColor[]? colors = lod.VertexColors is { Length: > 0 } ? lod.VertexColors[0].Colors : null;

            int bw = baseImg.Width;
            int bh = baseImg.Height;

            // Helper to sample localized EyeMask / FX2 channel at UV0 pixel (px, py)
            Vector4 eyeMaskCh = new(1f, 0f, 0f, 0f);
            if (vecParams.TryGetValue("EyeAnimation.EyeMaskChannel", out var emc))
                eyeMaskCh = new Vector4(emc.R, emc.G, emc.B, emc.A);
            float SampleEyeMaskAt(int px, int py)
            {
                if (eyeMaskImg is null) return 1f;
                int mx = Math.Clamp((int)((long)px * eyeMaskImg.Width / bw), 0, eyeMaskImg.Width - 1);
                int my = Math.Clamp((int)((long)py * eyeMaskImg.Height / bh), 0, eyeMaskImg.Height - 1);
                var mp = eyeMaskImg[mx, my];
                float v = (mp.R / 255f) * eyeMaskCh.X + (mp.G / 255f) * eyeMaskCh.Y + (mp.B / 255f) * eyeMaskCh.Z;
                return Math.Clamp(v, 0f, 1f);
            }

            // Pre-scan 2-eye UV1 tiles (u0_v0 & u1_v0) to:
            // (a) verify whether baseImg already has dark pupils baked in (e.g. EdibleCable, TrotUdon, CacaoLynx, QuiltLaze)
            // (b) compute exact eye UV1 bounding box per tile when FX2 / EyeMask isolates eyeballs inside a wider face tile (e.g. PrankCarbon!)
            bool shouldBakeTwoTilePupils = false;
            float[] tileMinU = [1f, 1f], tileMaxU = [0f, 0f], tileMinV = [1f, 1f], tileMaxV = [0f, 0f];
            bool pupilImgHasAlpha = false;
            Rgba32 pupilBgColor = new(255, 255, 255, 255);
            if (bakeTwoTilePupils)
            {
                if (pupilImg is not null)
                {
                    pupilBgColor = pupilImg[0, 0];
                    int minA = 255;
                    int sx = Math.Max(1, pupilImg.Width / 24);
                    int sy = Math.Max(1, pupilImg.Height / 24);
                    for (int y = 0; y < pupilImg.Height; y += sy)
                        for (int x = 0; x < pupilImg.Width; x += sx)
                            if (pupilImg[x, y].A < minA) minA = pupilImg[x, y].A;
                    pupilImgHasAlpha = minA < 235;
                }

                int eyeSampled = 0, eyeDark = 0;
                for (int f = 0; f < section.NumFaces; f++)
                {
                    int i0 = (int)lod.Indices[section.FirstIndex + f * 3 + 0];
                    int i1 = (int)lod.Indices[section.FirstIndex + f * 3 + 1];
                    int i2 = (int)lod.Indices[section.FirstIndex + f * 3 + 2];
                    var u1a = (Vector2)extraUv1[i0];
                    var u1b = (Vector2)extraUv1[i1];
                    var u1c = (Vector2)extraUv1[i2];
                    float avgU = (u1a.X + u1b.X + u1c.X) / 3f;
                    float avgV = (u1a.Y + u1b.Y + u1c.Y) / 3f;
                    if (avgV < 0.002f || avgV >= 1.0f || avgU < 0.002f || avgU >= 2.0f) continue;
                    int tileIdx = avgU >= 1.0f ? 1 : 0;

                    var u0a = (Vector2)lod.Vertices[i0].Uv;
                    var u0b = (Vector2)lod.Vertices[i1].Uv;
                    var u0c = (Vector2)lod.Vertices[i2].Uv;
                    float cu0 = (u0a.X + u0b.X + u0c.X) / 3f;
                    float cv0 = (u0a.Y + u0b.Y + u0c.Y) / 3f;
                    int cpx = Math.Clamp((int)(cu0 * (bw - 1)), 0, bw - 1);
                    int cpy = Math.Clamp((int)(cv0 * (bh - 1)), 0, bh - 1);
                    if (eyeMaskImg is not null && SampleEyeMaskAt(cpx, cpy) < 0.35f) continue;

                    float lu = avgU - tileIdx;
                    float lv = avgV;
                    if (lu < tileMinU[tileIdx]) tileMinU[tileIdx] = lu;
                    if (lu > tileMaxU[tileIdx]) tileMaxU[tileIdx] = lu;
                    if (lv < tileMinV[tileIdx]) tileMinV[tileIdx] = lv;
                    if (lv > tileMaxV[tileIdx]) tileMaxV[tileIdx] = lv;

                    var bp = baseImg[cpx, cpy];
                    float lum = (0.299f * bp.R + 0.587f * bp.G + 0.114f * bp.B) / 255f;
                    eyeSampled++;
                    if (lum < 0.25f) eyeDark++;
                }

                // Only bake pupils if the eye region on baseImg is blank/light sclera (< 3.5% dark pixels)!
                // Wait: PromDutch has a thick black ring around a giant empty white eye (only 1px center dot),
                // so also check the inner center 40% of each eye tile when eyeMaskImg is absent!
                float darkRatio = eyeSampled > 0 ? eyeDark / (float)eyeSampled : 0f;
                if (eyeSampled >= 8 && darkRatio < 0.035f)
                {
                    shouldBakeTwoTilePupils = true;
                }
                else if (eyeSampled >= 20 && eyeMaskImg is null && pupilTex is null)
                {
                    // Check specifically the inner center of the eye UV1 tile ([0.35..0.65]) for hollow white eyes like PromDutch!
                    int centerTotal = 0, centerDark = 0;
                    for (int f = 0; f < section.NumFaces; f++)
                    {
                        int i0 = (int)lod.Indices[section.FirstIndex + f * 3 + 0];
                        int i1 = (int)lod.Indices[section.FirstIndex + f * 3 + 1];
                        int i2 = (int)lod.Indices[section.FirstIndex + f * 3 + 2];
                        var u1a = (Vector2)extraUv1[i0];
                        var u1b = (Vector2)extraUv1[i1];
                        var u1c = (Vector2)extraUv1[i2];
                        float avgU = (u1a.X + u1b.X + u1c.X) / 3f;
                        float avgV = (u1a.Y + u1b.Y + u1c.Y) / 3f;
                        if (avgV < 0.35f || avgV > 0.65f || avgU < 0.002f || avgU >= 2.0f) continue;
                        float lu = avgU - MathF.Floor(avgU);
                        if (lu < 0.35f || lu > 0.65f) continue;
                        var u0a = (Vector2)lod.Vertices[i0].Uv;
                        var u0b = (Vector2)lod.Vertices[i1].Uv;
                        var u0c = (Vector2)lod.Vertices[i2].Uv;
                        int cpx = Math.Clamp((int)((u0a.X + u0b.X + u0c.X) / 3f * (bw - 1)), 0, bw - 1);
                        int cpy = Math.Clamp((int)((u0a.Y + u0b.Y + u0c.Y) / 3f * (bh - 1)), 0, bh - 1);
                        var bp = baseImg[cpx, cpy];
                        float lum = (0.299f * bp.R + 0.587f * bp.G + 0.114f * bp.B) / 255f;
                        centerTotal++;
                        if (lum < 0.25f) centerDark++;
                    }
                    if (centerTotal >= 6 && centerDark / (float)centerTotal < 0.04f)
                        shouldBakeTwoTilePupils = true;
                }
            }

            if (!hasFaceOverlay && !bake3dEyes && !shouldBakeTwoTilePupils && mouthTile2Uv1 is null)
                return;

            using var emissiveOutImg = hasEmissiveFlipbook ? new Image<Rgba32>(bw, bh, new Rgba32(0, 0, 0, 255)) : null;

            // 2. Rasterize UV1 face overlay + 2-eye UV1 PupilMap + u2_v0 Mouth + 3D vertex-color eyes onto UV0 baseImg!
            for (int f = 0; f < section.NumFaces; f++)
            {
                int i0 = (int)lod.Indices[section.FirstIndex + f * 3 + 0];
                int i1 = (int)lod.Indices[section.FirstIndex + f * 3 + 1];
                int i2 = (int)lod.Indices[section.FirstIndex + f * 3 + 2];

                // Skip triangles belonging to hidden ToonFE expressions (Hide Element XX = 1.0)
                if (colors is not null && hiddenBuckets.Count > 0
                    && IsHiddenToonTriangle(colors[i0], colors[i1], colors[i2], hiddenBuckets, hideMask))
                {
                    continue;
                }

                // Identify visible 3D eyeball triangles (FB_EyeVertexColorChannel = Green, R ~ 0, 0.05 < G < 0.85)
                bool is3dEyeTri = false;
                if (bake3dEyes && colors is not null)
                {
                    float avgR = (colors[i0].R + colors[i1].R + colors[i2].R) / (3f * 255f);
                    float avgG = (colors[i0].G + colors[i1].G + colors[i2].G) / (3f * 255f);
                    float avgB = (colors[i0].B + colors[i1].B + colors[i2].B) / (3f * 255f);
                    is3dEyeTri = avgR < 0.08f && avgB < 0.08f && avgG > 0.04f && avgG < 0.85f;
                }

                var u0a = (Vector2)lod.Vertices[i0].Uv;
                var u0b = (Vector2)lod.Vertices[i1].Uv;
                var u0c = (Vector2)lod.Vertices[i2].Uv;

                var u1a = (Vector2)extraUv1[i0];
                var u1b = (Vector2)extraUv1[i1];
                var u1c = (Vector2)extraUv1[i2];

                // Skip triangles outside the face UV1 region (including body tile u0_v1 where V >= 0.992 or collapsed at V=1.0!)
                if (MathF.Abs(u1a.X) <= 0.001f && MathF.Abs(u1a.Y) <= 0.001f
                    && MathF.Abs(u1b.X) <= 0.001f && MathF.Abs(u1b.Y) <= 0.001f
                    && MathF.Abs(u1c.X) <= 0.001f && MathF.Abs(u1c.Y) <= 0.001f)
                    continue;
                float avgTriV = (u1a.Y + u1b.Y + u1c.Y) / 3f;
                float triVSpan = MathF.Max(u1a.Y, MathF.Max(u1b.Y, u1c.Y)) - MathF.Min(u1a.Y, MathF.Min(u1b.Y, u1c.Y));
                float triUSpan = MathF.Max(u1a.X, MathF.Max(u1b.X, u1c.X)) - MathF.Min(u1a.X, MathF.Min(u1b.X, u1c.X));
                // Body triangles parked at UV1=(0,1) or UV1=(u,1.0) have avgTriV >= 0.992 and tiny UV1 span — NEVER overwrite them!
                if (avgTriV < -0.02f || avgTriV > 1.02f) continue;
                if (avgTriV >= 0.985f && triVSpan < 0.015f) continue;
                if (triUSpan < 0.0005f && triVSpan < 0.0005f) continue;

                float avgTriU = (u1a.X + u1b.X + u1c.X) / 3f;
                bool isTile2MouthTri = mouthTile2Uv1 is not null && avgTriU >= 1.98f && avgTriU <= 3.02f;
                bool isTwoTileEyeTri = shouldBakeTwoTilePupils && avgTriU >= -0.02f && avgTriU < 2.0f;

                float ax = u0a.X * (bw - 1), ay = u0a.Y * (bh - 1);
                float bx = u0b.X * (bw - 1), by = u0b.Y * (bh - 1);
                float cx = u0c.X * (bw - 1), cy = u0c.Y * (bh - 1);

                float denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
                if (MathF.Abs(denom) < 1e-4f) continue;
                float invDenom = 1f / denom;

                int minX = Math.Clamp((int)MathF.Floor(MathF.Min(ax, MathF.Min(bx, cx))) - 1, 0, bw - 1);
                int maxX = Math.Clamp((int)MathF.Ceiling(MathF.Max(ax, MathF.Max(bx, cx))) + 1, 0, bw - 1);
                int minY = Math.Clamp((int)MathF.Floor(MathF.Min(ay, MathF.Min(by, cy))) - 1, 0, bh - 1);
                int maxY = Math.Clamp((int)MathF.Ceiling(MathF.Max(ay, MathF.Max(by, cy))) + 1, 0, bh - 1);

                for (int py = minY; py <= maxY; py++)
                {
                    for (int px = minX; px <= maxX; px++)
                    {
                        float w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) * invDenom;
                        float w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) * invDenom;
                        float w2 = 1f - w0 - w1;
                        if (w0 < -0.01f || w1 < -0.01f || w2 < -0.01f) continue;

                        float rawU = w0 * u1a.X + w1 * u1b.X + w2 * u1c.X;
                        float rawV = w0 * u1a.Y + w1 * u1b.Y + w2 * u1c.Y;
                        if (rawV < -0.02f || rawV > 1.02f) continue;

                        if (is3dEyeTri)
                        {
                            // Preserve existing crisp black cartoon eyelash outlines on baseImg
                            var curPx = baseImg[px, py];
                            float curLum = (curPx.R * 0.299f + curPx.G * 0.587f + curPx.B * 0.114f) / 255f;
                            if (curLum < 0.14f) continue;

                            bool isRightEye = rawU >= 1.0f;
                            float eu = rawU - MathF.Floor(rawU);
                            float ev = Math.Clamp(rawV, 0f, 1f);
                            var pOff = isRightEye ? pupilOffR : pupilOffL;

                            Rgba32 eyeOut = eyeballRgba;
                            if (pupilImg is not null)
                            {
                                float effScale = Math.Clamp(pupilScale, 0.85f, 1.45f);
                                float su = (eu - 0.5f) * effScale + 0.5f - pOff.R * 0.08f;
                                float sv = (ev - 0.5f) * effScale + 0.5f + pOff.G * 0.08f;
                                if (su >= 0f && su <= 1f && sv >= 0f && sv <= 1f)
                                {
                                    float texU = pupilIs2x1 ? su * 0.5f : su;
                                    var pSample = SampleBilinear(pupilImg, texU, sv);
                                    float pLum = (pSample.R * 0.299f + pSample.G * 0.587f + pSample.B * 0.114f) / 255f;
                                    bool isPinkScleraKey = pSample.R > pSample.G + 35 && pSample.R > pSample.B + 35;
                                    if (!isPinkScleraKey)
                                    {
                                        if (pLum < 0.28f)
                                            eyeOut = new Rgba32(18, 10, 14, 255);
                                        else if (pLum > 0.78f)
                                            eyeOut = pSample;
                                        else
                                            eyeOut = pupilRgba;
                                    }
                                }
                            }
                            else
                            {
                                float cxEye = 0.5f + pOff.R * 0.25f;
                                float cyEye = 0.5f - pOff.G * 0.25f;
                                float rx = 0.17f / MathF.Sqrt(pupilScale);
                                float ry = 0.26f / MathF.Sqrt(pupilScale);
                                float dx = (eu - cxEye) / rx;
                                float dy = (ev - cyEye) / ry;
                                float d2 = dx * dx + dy * dy;
                                if (d2 <= 0.38f)
                                    eyeOut = new Rgba32(18, 8, 12, 255);
                                else if (d2 <= 1.0f)
                                    eyeOut = pupilRgba;
                            }
                            baseImg[px, py] = eyeOut;
                            continue;
                        }

                        if (isTile2MouthTri && mouthTile2Uv1 is not null)
                        {
                            float mu = Math.Clamp(rawU - 2.0f, 0f, 1f);
                            float mv = Math.Clamp(rawV, 0f, 1f);
                            var mOv = SampleBilinear(mouthTile2Uv1, mu, mv);
                            if (mOv.A > 4)
                                baseImg[px, py] = AlphaBlend(baseImg[px, py], mOv);
                            continue;
                        }

                        if (isTwoTileEyeTri)
                        {
                            float eyeMaskW = SampleEyeMaskAt(px, py);
                            if (eyeMaskW < 0.25f) continue;

                            int tileIdx = rawU >= 1.0f ? 1 : 0;
                            float eu = Math.Clamp(rawU - tileIdx, 0f, 1f);
                            float ev = Math.Clamp(rawV, 0f, 1f);

                            // When a localized FX2/EyeMask isolates eyeballs inside a wider face UV1 tile (e.g. Elf on the Shelf!),
                            // normalize (eu, ev) to the exact eyeball UV1 bounding box so PupilMap lands dead-center on each eyeball!
                            float spanU = tileMaxU[tileIdx] - tileMinU[tileIdx];
                            float spanV = tileMaxV[tileIdx] - tileMinV[tileIdx];
                            bool isSubRegionMask = eyeMaskImg is not null && spanU > 0.04f && spanV > 0.04f
                                && (spanU < 0.85f || spanV < 0.85f);
                            if (isSubRegionMask)
                            {
                                eu = (eu - tileMinU[tileIdx]) / spanU;
                                ev = (ev - tileMinV[tileIdx]) / spanV;
                            }

                            var pOff = tileIdx == 1 ? pupilOffR : pupilOffL;
                            float effScale = isSubRegionMask ? Math.Clamp(pupilScale * 0.78f, 0.70f, 1.05f) : Math.Clamp(pupilScale, 0.70f, 2.0f);
                            float offX = isSubRegionMask ? 0f : Math.Clamp(pOff.R, -0.15f, 0.15f);
                            float offY = isSubRegionMask ? 0f : Math.Clamp(pOff.G, -0.15f, 0.15f);

                            if (pupilImg is not null)
                            {
                                float su = (eu - 0.5f) * effScale + 0.5f + offX;
                                float sv = (ev - 0.5f) * effScale + 0.5f + offY;
                                if (su >= 0f && su <= 1f && sv >= 0f && sv <= 1f)
                                {
                                    float texU = pupilIs2x1 ? su * 0.5f : su;
                                    var pSample = SampleBilinear(pupilImg, texU, sv);
                                    if (pupilImgHasAlpha)
                                    {
                                        byte effA = (byte)Math.Clamp(pSample.A * eyeMaskW, 0f, 255f);
                                        if (effA > 4)
                                            baseImg[px, py] = AlphaBlend(baseImg[px, py], new Rgba32(pSample.R, pSample.G, pSample.B, effA));
                                    }
                                    else
                                    {
                                        // Opaque pupil sheet (e.g. Squanchy T_AboutJury_Pupil_D)
                                        byte effA = (byte)Math.Clamp(eyeMaskW * 255f, 0f, 255f);
                                        baseImg[px, py] = AlphaBlend(baseImg[px, py], new Rgba32(pSample.R, pSample.G, pSample.B, effA));
                                    }
                                }
                                else if (!pupilImgHasAlpha)
                                {
                                    byte effA = (byte)Math.Clamp(eyeMaskW * 255f, 0f, 255f);
                                    baseImg[px, py] = AlphaBlend(baseImg[px, py], new Rgba32(pupilBgColor.R, pupilBgColor.G, pupilBgColor.B, effA));
                                }
                            }
                            else
                            {
                                // Procedural cartoon black SDF dot pupil (ElixirFret, ZestySilo, PromDutch)
                                var curPx = baseImg[px, py];
                                float curLum = (curPx.R * 0.299f + curPx.G * 0.587f + curPx.B * 0.114f) / 255f;
                                if (curLum < 0.12f) continue; // Keep existing thick black cartoon eye outlines!
                                float baseRad = pupilScale < 0.45f
                                    ? 0.14f // Small crisp dot pupil (e.g. Rigby PromDutch PupilMap_Scale=0.30)
                                    : Math.Clamp(0.22f / MathF.Sqrt(Math.Clamp(pupilScale, 0.5f, 2.2f)), 0.13f, 0.28f);
                                float rx = baseRad;
                                float ry = Math.Clamp(baseRad * pupilUvRatio, 0.13f, 0.36f);
                                float dx = (eu - 0.5f) / rx;
                                float dy = (ev - 0.5f) / ry;
                                float dist = MathF.Sqrt(dx * dx + dy * dy);
                                if (dist < 1.08f)
                                {
                                    float alpha = Math.Clamp((1.08f - dist) / 0.14f, 0f, 1f) * eyeMaskW;
                                    baseImg[px, py] = AlphaBlend(baseImg[px, py], new Rgba32(14, 14, 18, (byte)(alpha * 255f)));
                                }
                            }
                            continue;
                        }

                        if (!hasFaceOverlay) continue;

                        // Main head / face UV1 projection (apply UDIM shift when FB_MouthUVOffsetX shifts [-1,0] -> [0,1])
                        float shiftedU = rawU + mouthUdimShift;
                        if (shiftedU < -0.02f || shiftedU > 1.02f) continue;
                        float fU = Math.Clamp(shiftedU, 0f, 1f);
                        float fV = Math.Clamp(rawV, 0f, 1f);
                        var overlay = SampleBilinear(faceUv1, fU, fV);
                        if (overlay.A > 4)
                        {
                            baseImg[px, py] = AlphaBlend(baseImg[px, py], overlay);
                            if (emissiveOutImg is not null)
                                emissiveOutImg[px, py] = AlphaBlend(emissiveOutImg[px, py], overlay);
                        }
                    }
                }
            }

            using var ms = new MemoryStream();
            baseImg.SaveAsPng(ms);
            ImageBuilder bakedImg = ms.ToArray();
            bakedImg.Name = $"{rawMat.Name}_BakedFace";
            matBuilder.WithBaseColor(Vector4.One);
            matBuilder.WithChannelImage(KnownChannel.BaseColor, bakedImg);

            if (emissiveOutImg is not null)
            {
                using var ems = new MemoryStream();
                emissiveOutImg.SaveAsPng(ems);
                ImageBuilder emImg = ems.ToArray();
                emImg.Name = $"{rawMat.Name}_BakedFaceEmissive";
                matBuilder.WithChannelImage(KnownChannel.Emissive, emImg);
                matBuilder.WithEmissive(Vector3.One, 1.35f);
            }
        }
        catch { }
    }

    /// <summary>
    /// Bakes localized holographic ThinFilm foil prints (TechArtMask * ThinFilmMaskChannel) onto dark BaseColor fabrics
    /// (e.g. Park Day Peely / Character_SkipAbate chest emblem) so decals rendered solely via UE5 ThinFilm shading
    /// appear crisply in standard glTF 2.0 PBR.
    /// </summary>
    private static void TryBakeThinFilmFoilOntoMaterial(
        UMaterialInterface? rawMat,
        MaterialBuilder matBuilder,
        ExportOptions options)
    {
        if (rawMat is not UMaterialInstanceConstant) return;
        var existingImg = matBuilder.GetChannel(KnownChannel.BaseColor)?.Texture?.PrimaryImage;
        if (existingImg is null || existingImg.Content.IsEmpty) return;
        if (existingImg.Name is { } en && en.Contains("_ThinFilm", StringComparison.Ordinal))
            return;

        try
        {
            var texParams = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
            var vecParams = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
            var scalarParams = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
            CollectMaterialInstanceChainParams(rawMat, texParams, vecParams, scalarParams);

            if (!texParams.TryGetValue("TechArtMask", out var tamTex) || tamTex is null) return;
            if (!vecParams.TryGetValue("ThinFilmMaskChannel", out var tfCh)) return;
            float chR = Math.Clamp(tfCh.R, 0f, 1f);
            float chG = Math.Clamp(tfCh.G, 0f, 1f);
            float chB = Math.Clamp(tfCh.B, 0f, 1f);
            if (chR + chG + chB < 0.1f) return;

            var tamPng = MaterialTextureConverter.Encode(new FMaterialTexture(tamTex), options);
            if (tamPng is null || tamPng.Length == 0) return;

            using var baseImg = SixLabors.ImageSharp.Image.Load<Rgba32>(existingImg.Content.Content.Span);
            using var tamImg = SixLabors.ImageSharp.Image.Load<Rgba32>(tamPng);

            int bw = baseImg.Width, bh = baseImg.Height;
            int tw = tamImg.Width, th = tamImg.Height;
            if (bw < 64 || bh < 64 || tw < 32 || th < 32) return;

            // Sample mask coverage & underlying base luminance to ensure this is a dark-fabric foil decal (not full armor)
            long maskedCount = 0;
            double lumSum = 0;
            int minX = bw, maxX = 0, minY = bh, maxY = 0;
            int step = Math.Max(1, bw / 512);
            long sampledTotal = 0;

            for (int py = 0; py < bh; py += step)
            {
                int ty = Math.Clamp((int)((py + 0.5f) / bh * th), 0, th - 1);
                for (int px = 0; px < bw; px += step)
                {
                    sampledTotal++;
                    int tx = Math.Clamp((int)((px + 0.5f) / bw * tw), 0, tw - 1);
                    var tp = tamImg[tx, ty];
                    float m = Math.Clamp((tp.R * chR + tp.G * chG + tp.B * chB) / 255f, 0f, 1f);
                    if (m > 0.15f)
                    {
                        maskedCount++;
                        var bp = baseImg[px, py];
                        lumSum += (0.299 * bp.R + 0.587 * bp.G + 0.114 * bp.B) / 255.0;
                        if (px < minX) minX = px;
                        if (px > maxX) maxX = px;
                        if (py < minY) minY = py;
                        if (py > maxY) maxY = py;
                    }
                }
            }

            if (sampledTotal == 0 || maskedCount < 8) return;
            double frac = maskedCount / (double)sampledTotal;
            double avgLum = lumSum / maskedCount;
            // Only bake localized foil decals (< 18% of UV0) sitting on dark fabric (avgLum < 0.28)
            if (frac < 0.0003 || frac > 0.18 || avgLum > 0.28) return;

            int pad = Math.Max(4, step * 2);
            int x0 = Math.Max(0, minX - pad), x1 = Math.Min(bw - 1, maxX + pad);
            int y0 = Math.Max(0, minY - pad), y1 = Math.Min(bh - 1, maxY + pad);
            float spanX = MathF.Max(1f, x1 - x0);
            float spanY = MathF.Max(1f, y1 - y0);

            bool hasExistingEmissive = matBuilder.GetChannel(KnownChannel.Emissive)?.Texture?.PrimaryImage is not null;
            using var emissiveImg = !hasExistingEmissive ? new Image<Rgba32>(bw, bh, new Rgba32(0, 0, 0, 255)) : null;

            for (int py = y0; py <= y1; py++)
            {
                int ty = Math.Clamp((int)((py + 0.5f) / bh * th), 0, th - 1);
                float ny = (py - y0) / spanY;
                for (int px = x0; px <= x1; px++)
                {
                    int tx = Math.Clamp((int)((px + 0.5f) / bw * tw), 0, tw - 1);
                    var tp = tamImg[tx, ty];
                    float m = Math.Clamp((tp.R * chR + tp.G * chG + tp.B * chB) / 255f, 0f, 1f);
                    if (m <= 0.05f) continue;

                    float nx = (px - x0) / spanX;
                    // Smooth iridescent holographic foil palette (aqua cyan -> pearl lavender/pink -> vibrant sky cyan)
                    float wave = 0.5f + 0.5f * MathF.Sin((nx * 1.6f + ny * 1.3f) * MathF.PI * 2f - 0.6f);
                    float wave2 = 0.5f + 0.5f * MathF.Cos((nx * 2.2f - ny * 1.7f) * MathF.PI * 1.5f);
                    float r = Math.Clamp(0.28f + 0.64f * wave2 * (0.45f + 0.55f * wave), 0f, 1f);
                    float g = Math.Clamp(0.76f + 0.22f * (1f - wave2 * 0.45f), 0f, 1f);
                    float b = Math.Clamp(0.92f + 0.08f * wave, 0f, 1f);

                    // Boost crispness on thin outline / sparkle edges (0.15 < m < 0.75)
                    float alpha = Math.Clamp(m * 1.15f, 0f, 1f);
                    var bp = baseImg[px, py];
                    byte outR = (byte)Math.Clamp(MathF.Round(bp.R * (1f - alpha) + r * 255f * alpha), 0, 255);
                    byte outG = (byte)Math.Clamp(MathF.Round(bp.G * (1f - alpha) + g * 255f * alpha), 0, 255);
                    byte outB = (byte)Math.Clamp(MathF.Round(bp.B * (1f - alpha) + b * 255f * alpha), 0, 255);
                    baseImg[px, py] = new Rgba32(outR, outG, outB, bp.A);

                    if (emissiveImg is not null)
                    {
                        emissiveImg[px, py] = new Rgba32(
                            (byte)Math.Clamp(MathF.Round(r * 255f * alpha * 0.35f), 0, 255),
                            (byte)Math.Clamp(MathF.Round(g * 255f * alpha * 0.35f), 0, 255),
                            (byte)Math.Clamp(MathF.Round(b * 255f * alpha * 0.35f), 0, 255),
                            255);
                    }
                }
            }

            using var ms = new MemoryStream();
            baseImg.SaveAsPng(ms);
            ImageBuilder bakedImg = ms.ToArray();
            bakedImg.Name = $"{(existingImg.Name ?? rawMat.Name)}_ThinFilm";
            matBuilder.WithChannelImage(KnownChannel.BaseColor, bakedImg);

            if (emissiveImg is not null)
            {
                using var ems = new MemoryStream();
                emissiveImg.SaveAsPng(ems);
                ImageBuilder emIb = ems.ToArray();
                emIb.Name = $"{rawMat.Name}_ThinFilmEmissive";
                matBuilder.WithChannelImage(KnownChannel.Emissive, emIb);
                matBuilder.WithEmissive(Vector3.One, 1.0f);
            }
        }
        catch { }
    }
    private static void TryApplySpriteGradientTint(
        UMaterialInterface? rawMat,
        MaterialBuilder matBuilder)
    {
        if (rawMat is not UMaterialInstanceConstant) return;
        if (!rawMat.Name.Contains("Sprite", StringComparison.OrdinalIgnoreCase)) return;
        if (rawMat.Name.Contains("_Unlit", StringComparison.OrdinalIgnoreCase)) return;
        try
        {
            var texParams = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
            var vecParams = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
            var scalarParams = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
            CollectMaterialInstanceChainParams(rawMat, texParams, vecParams, scalarParams);

            if (!vecParams.TryGetValue("3ColorGradient_ColorA", out var colA)
                || !vecParams.TryGetValue("3ColorGradient_ColorB", out var colB))
                return;
            vecParams.TryGetValue("3ColorGradient_ColorC", out var colC);
            bool hasC = vecParams.ContainsKey("3ColorGradient_ColorC");

            float lr = hasC ? (colA.R * 0.35f + colB.R * 0.40f + colC.R * 0.25f) : (colA.R * 0.45f + colB.R * 0.55f);
            float lg = hasC ? (colA.G * 0.35f + colB.G * 0.40f + colC.G * 0.25f) : (colA.G * 0.45f + colB.G * 0.55f);
            float lb = hasC ? (colA.B * 0.35f + colB.B * 0.40f + colC.B * 0.25f) : (colA.B * 0.45f + colB.B * 0.55f);

            // Only apply if gradient actually tints/darkens away from pure white (1,1,1)
            if (lr > 0.92f && lg > 0.92f && lb > 0.92f) return;

            static float LinToSrgb(float c)
            {
                c = Math.Clamp(c, 0.04f, 1f);
                return c <= 0.0031308f ? 12.92f * c : 1.055f * MathF.Pow(c, 1f / 2.4f) - 0.055f;
            }
            matBuilder.WithBaseColor(new Vector4(LinToSrgb(lr), LinToSrgb(lg), LinToSrgb(lb), 1f));
        }
        catch { }
    }

    private static void ApplyMaterialParamPatch(
        MaterialBuilder builder,
        UMaterialInterface? rawMat,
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

        // Composite masked multi-zone custom colors (e.g. Companion Custom Color Mask + Primary/Secondary/Tertiary Color
        // + TechArtMask ClothFuzzTint) directly onto BaseColor texture so customizable Sidekicks render in full color!
        bool bakedCustomMask = TryBakeCustomColorMaskOntoMaterial(builder, rawMat, patch, options);

        // Color parameter overrides (e.g. Blackheart skeleton glow Color, EmissiveTint, tint colors)
        foreach (var (paramName, col) in patch.ColorParams)
        {
            var lower = paramName.ToLowerInvariant().Replace(" ", "");
            if (lower.Contains("emissive") || lower.Contains("glow") || lower == "color" || lower.Contains("fx"))
            {
                var rgb = new Vector3(Math.Max(0, col.X), Math.Max(0, col.Y), Math.Max(0, col.Z));
                if (rgb.LengthSquared() > 0.001f)
                {
                    // Convert linear Unreal color to display-friendly emissive RGB
                    var srgb = new Vector3(
                        MathF.Pow(Math.Clamp(rgb.X, 0f, 1f), 1f / 2.2f),
                        MathF.Pow(Math.Clamp(rgb.Y, 0f, 1f), 1f / 2.2f),
                        MathF.Pow(Math.Clamp(rgb.Z, 0f, 1f), 1f / 2.2f)
                    );
                    var strength = MathF.Max(1f, MathF.Max(rgb.X, MathF.Max(rgb.Y, rgb.Z)));
                    builder.WithEmissive(srgb, MathF.Min(strength, 2.5f));
                }
            }
            else if (!bakedCustomMask && (lower.Contains("basecolor") || lower.Contains("diffuse") || lower.Contains("tint") || lower.Contains("albedo") || lower.Contains("cloth")))
            {
                if (lower.Contains("clothfuzz")) continue; // Handled via TechArtMask channel, never tint whole mesh
                var clamped = new Vector4(
                    MathF.Pow(Math.Clamp(col.X, 0f, 1f), 1f / 2.2f),
                    MathF.Pow(Math.Clamp(col.Y, 0f, 1f), 1f / 2.2f),
                    MathF.Pow(Math.Clamp(col.Z, 0f, 1f), 1f / 2.2f),
                    1.0f
                );
                builder.WithBaseColor(clamped);
            }
        }
    }

    private static bool TryBakeCustomColorMaskOntoMaterial(
        MaterialBuilder builder,
        UMaterialInterface? rawMat,
        MaterialParamPatch patch,
        ExportOptions options)
    {
        if (rawMat is null || patch.ColorParams.Count == 0) return false;

        Vector4? FindColor(params string[] keys)
        {
            foreach (var k in keys)
            {
                foreach (var kv in patch.ColorParams)
                {
                    if (kv.Key.Replace(" ", "").Equals(k, StringComparison.OrdinalIgnoreCase))
                        return kv.Value;
                }
            }
            return null;
        }

        var primaryCol = FindColor("PrimaryColor", "ColorA", "BaseColor");
        var secondaryCol = FindColor("SecondaryColor", "ColorB");
        var tertiaryCol = FindColor("TertiaryColor", "ColorC");
        var clothFuzzCol = FindColor("ClothFuzzTint");

        if (primaryCol is null && secondaryCol is null && tertiaryCol is null && clothFuzzCol is null)
            return false;

        var hTex = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
        var hVec = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
        var hScal = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
        CollectMaterialInstanceChainParams(rawMat, hTex, hVec, hScal);

        UTexture? customMaskTex = null;
        foreach (var k in new[] { "Custom Color Mask", "CustomColorMask", "ColorMask" })
        {
            if (hTex.TryGetValue(k, out var t)) { customMaskTex = t; break; }
        }
        UTexture? techArtMaskTex = null;
        if (clothFuzzCol is not null && hTex.TryGetValue("TechArtMask", out var tam))
            techArtMaskTex = tam;

        if (customMaskTex is null && techArtMaskTex is null) return false;

        var baseChannel = builder.GetChannel(KnownChannel.BaseColor);
        var baseImgContent = baseChannel?.Texture?.PrimaryImage?.Content;
        if (baseImgContent is null || baseImgContent.Value.IsEmpty) return false;

        try
        {
            using var baseImg = SixLabors.ImageSharp.Image.Load<SixLabors.ImageSharp.PixelFormats.Rgba32>(baseImgContent.Value.Content.Span);
            SixLabors.ImageSharp.Image<SixLabors.ImageSharp.PixelFormats.Rgba32>? cmImg = null;
            SixLabors.ImageSharp.Image<SixLabors.ImageSharp.PixelFormats.Rgba32>? tamImg = null;
            try
            {
                if (customMaskTex is not null)
                {
                    var cmPng = MaterialTextureConverter.Encode(new FMaterialTexture(customMaskTex), options);
                    if (cmPng is { Length: > 0 })
                        cmImg = SixLabors.ImageSharp.Image.Load<SixLabors.ImageSharp.PixelFormats.Rgba32>(cmPng);
                }
                if (techArtMaskTex is not null)
                {
                    var tamPng = MaterialTextureConverter.Encode(new FMaterialTexture(techArtMaskTex), options);
                    if (tamPng is { Length: > 0 })
                        tamImg = SixLabors.ImageSharp.Image.Load<SixLabors.ImageSharp.PixelFormats.Rgba32>(tamPng);
                }
                if (cmImg is null && tamImg is null) return false;

                static Vector4 GetMaskVec(Dictionary<string, FLinearColor> vecs, string key, Vector4 fallback)
                {
                    if (vecs.TryGetValue(key, out var c))
                        return new Vector4(c.R, c.G, c.B, c.A);
                    return fallback;
                }

                static Vector3 LinearToSrgb(Vector4 c) => new(
                    MathF.Pow(Math.Clamp(c.X, 0f, 1f), 1f / 2.2f),
                    MathF.Pow(Math.Clamp(c.Y, 0f, 1f), 1f / 2.2f),
                    MathF.Pow(Math.Clamp(c.Z, 0f, 1f), 1f / 2.2f)
                );

                static float SampleMask(SixLabors.ImageSharp.Image<SixLabors.ImageSharp.PixelFormats.Rgba32> img, int x, int y, int bw, int bh, Vector4 chMask)
                {
                    int mx = Math.Clamp((int)((long)x * img.Width / bw), 0, img.Width - 1);
                    int my = Math.Clamp((int)((long)y * img.Height / bh), 0, img.Height - 1);
                    var px = img[mx, my];
                    float w = (px.R / 255f) * chMask.X
                            + (px.G / 255f) * chMask.Y
                            + (px.B / 255f) * chMask.Z
                            + (px.A / 255f) * chMask.W;
                    return Math.Clamp(w, 0f, 1f);
                }

                var priCh = GetMaskVec(hVec, "PrimaryMaskChannel", new Vector4(1f, 0f, 0f, 0f));
                var secCh = GetMaskVec(hVec, "SecondaryMaskChannel", new Vector4(0f, 1f, 0f, 0f));
                var terCh = GetMaskVec(hVec, "TertiaryMaskChannel", new Vector4(0f, 0f, 1f, 0f));
                var cfCh = GetMaskVec(hVec, "ClothFuzzMaskChannel", new Vector4(0f, 1f, 0f, 0f));

                var priRgb = primaryCol.HasValue ? LinearToSrgb(primaryCol.Value) : Vector3.One;
                var secRgb = secondaryCol.HasValue ? LinearToSrgb(secondaryCol.Value) : Vector3.One;
                var terRgb = tertiaryCol.HasValue ? LinearToSrgb(tertiaryCol.Value) : Vector3.One;
                var cfRgb = clothFuzzCol.HasValue ? LinearToSrgb(clothFuzzCol.Value) : Vector3.One;

                int bw = baseImg.Width;
                int bh = baseImg.Height;
                for (int y = 0; y < bh; y++)
                {
                    for (int x = 0; x < bw; x++)
                    {
                        var px = baseImg[x, y];
                        var col = new Vector3(px.R / 255f, px.G / 255f, px.B / 255f);
                        float lum = Math.Clamp(0.299f * col.X + 0.587f * col.Y + 0.114f * col.Z, 0.05f, 1f);
                        // Brighten mid-grey base so tinted colors stay vibrant and faithful to UE5 lighting
                        float shade = Math.Clamp(lum * 1.25f, 0.08f, 1.15f);

                        if (cmImg is not null)
                        {
                            if (primaryCol.HasValue)
                            {
                                float w = SampleMask(cmImg, x, y, bw, bh, priCh);
                                if (w > 0.02f) col = Vector3.Lerp(col, priRgb * shade, w);
                            }
                            if (secondaryCol.HasValue)
                            {
                                float w = SampleMask(cmImg, x, y, bw, bh, secCh);
                                if (w > 0.02f) col = Vector3.Lerp(col, secRgb * shade, w);
                            }
                            if (tertiaryCol.HasValue)
                            {
                                float w = SampleMask(cmImg, x, y, bw, bh, terCh);
                                if (w > 0.02f) col = Vector3.Lerp(col, terRgb * shade, w);
                            }
                        }
                        if (tamImg is not null && clothFuzzCol.HasValue)
                        {
                            float w = SampleMask(tamImg, x, y, bw, bh, cfCh);
                            if (w > 0.02f) col = Vector3.Lerp(col, cfRgb * shade, w);
                        }

                        baseImg[x, y] = new SixLabors.ImageSharp.PixelFormats.Rgba32(
                            (byte)Math.Clamp(col.X * 255f, 0f, 255f),
                            (byte)Math.Clamp(col.Y * 255f, 0f, 255f),
                            (byte)Math.Clamp(col.Z * 255f, 0f, 255f),
                            px.A
                        );
                    }
                }

                using var ms = new MemoryStream();
                SixLabors.ImageSharp.ImageExtensions.SaveAsPng(baseImg, ms);
                ImageBuilder tintedImg = ms.ToArray();
                tintedImg.Name = $"{rawMat.Name}_Tinted";
                builder.WithChannelImage(KnownChannel.BaseColor, tintedImg);
                return true;
            }
            finally
            {
                cmImg?.Dispose();
                tamImg?.Dispose();
            }
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Reads UE5 ToonFE "Hide Element 01..10" scalar parameters + "Hide Vertex Channel" vector mask,
    /// plus UE5 Companion stacked vertex-color eye expression shaders (ShadowLap, WartyBark, OraclePlane)
    /// where VertColor_DefaultPose (0.10) is shown while alternate Blink/Squint/BrowDown/Wide buckets are hidden.
    /// </summary>
    private static List<float> BuildHiddenToonBuckets(
        Dictionary<string, float> scalarParams,
        Dictionary<string, FLinearColor> vecParams,
        out Vector3 channelMask)
    {
        var buckets = new List<float>();
        channelMask = new Vector3(1f, 1f, 0f);
        if (vecParams.TryGetValue("Hide Vertex Channel", out var hvc))
        {
            channelMask = new Vector3(hvc.R, hvc.G, hvc.B);
        }

        (string Name, float Bucket)[] defs =
        [
            ("Hide Element 01", 0.10f),
            ("Hide Element 0_5", 0.15f),
            ("Hide Element 02", 0.20f),
            ("Hide Element 1_5", 0.25f),
            ("Hide Element 03", 0.30f),
            ("Hide Element 2_5", 0.35f),
            ("Hide Element 04", 0.40f),
            ("Hide Element 3_5", 0.45f),
            ("Hide Element 05", 0.50f),
            ("Hide Element 4_5", 0.55f),
            ("Hide Element 06", 0.60f),
            ("Hide Element 5_5", 0.65f),
            ("Hide Element 07", 0.70f),
            ("Hide Element 6_5", 0.75f),
            ("Hide Element 08", 0.80f),
            ("Hide Element 7_5", 0.85f),
            ("Hide Element 09", 0.90f),
            ("Hide Element 8_5", 0.95f),
            ("Hide Element 10", 1.00f),
        ];

        foreach (var (pName, bucketVal) in defs)
        {
            if (scalarParams.TryGetValue(pName, out var val) && val >= 0.5f)
            {
                buckets.Add(bucketVal);
            }
        }

        // Stacked 3D vertex-color expression poses (e.g. Companion_ShadowLap, Companion_OraclePlane):
        // when no explicit Hide Element scalars hide alternate poses, hide non-default VertColor_* pose buckets
        // so Blink / Squint / BrowDown / EyeWide geometry doesn't stack on top of DefaultPose!
        if (buckets.Count == 0 && scalarParams.TryGetValue("VertColor_DefaultPose", out var defaultPoseVal))
        {
            if (vecParams.TryGetValue("EyeVertexColorChannel", out var evc))
                channelMask = new Vector3(evc.R, evc.G, evc.B);
            else if (vecParams.TryGetValue("BrowVertexColorChannel", out var bvc))
                channelMask = new Vector3(bvc.R, bvc.G, bvc.B);

            foreach (var kv in scalarParams)
            {
                if (!kv.Key.StartsWith("VertColor_", StringComparison.OrdinalIgnoreCase)) continue;
                if (kv.Key.Equals("VertColor_DefaultPose", StringComparison.OrdinalIgnoreCase)) continue;
                if (kv.Value >= 0.05f && kv.Value <= 0.85f && MathF.Abs(kv.Value - defaultPoseVal) > 0.025f)
                {
                    if (!buckets.Any(b => MathF.Abs(b - kv.Value) < 0.01f))
                        buckets.Add(kv.Value);
                }
            }
        }
        else if (buckets.Count == 0
            && vecParams.ContainsKey("FB_EyeRemap_0-3")
            && vecParams.TryGetValue("DebugVertColorChannel", out var dvc)
            && !scalarParams.ContainsKey("FB_EyeUVScale"))
        {
            // Companion_OraclePlane: 5 stacked 3D eye expressions on Green vertex color (0.10 = default open eyes)
            channelMask = new Vector3(dvc.R, dvc.G, dvc.B);
            buckets.AddRange([0.15f, 0.20f, 0.25f, 0.30f, 0.35f, 0.40f, 0.45f, 0.50f]);
        }

        // Peely / Banana stacked 3D eye & eyebrow expression poses (M_MED_Banana_Body and all child skins such as
        // Park Day Peely / Character_SkipAbate, Classic Peely, Agent Peely, Unpeely, etc.):
        // R=0.30 is default open eyes; R=0.50 is blinking/squinting eyes; G=0.10/0.20/0.40 are 3D eyebrow expression poses
        // hidden at rest pose when R_blink_pose / C_glabella_down_pose / C_glabella_up_pose / R_brow_up_pose == 0.
        if (scalarParams.ContainsKey("R_blink_pose") && scalarParams.ContainsKey("C_glabella_down_pose"))
        {
            channelMask = new Vector3(1f, 1f, 0f);
            foreach (var b in new[] { 0.10f, 0.20f, 0.40f, 0.50f })
            {
                if (!buckets.Any(existing => MathF.Abs(existing - b) < 0.01f))
                    buckets.Add(b);
            }
        }

        return buckets;
    }

    private static bool IsHiddenToonTriangle(
        FColor c0,
        FColor c1,
        FColor c2,
        List<float> hiddenBuckets,
        Vector3 channelMask)
    {
        if (hiddenBuckets.Count == 0) return false;
        float r = (c0.R + c1.R + c2.R) / (3f * 255f);
        float g = (c0.G + c1.G + c2.G) / (3f * 255f);
        float b = (c0.B + c1.B + c2.B) / (3f * 255f);

        // Main white head / body vertices (1,1,1) or pure black (0,0,0) are NEVER hidden
        if (r > 0.92f && g > 0.92f && b > 0.92f) return false;
        if (r < 0.04f && g < 0.04f && b < 0.04f) return false;

        bool MatchesBucket(float v)
        {
            if (v < 0.05f || v > 0.96f) return false;
            for (int i = 0; i < hiddenBuckets.Count; i++)
            {
                if (MathF.Abs(v - hiddenBuckets[i]) <= 0.024f) return true;
            }
            return false;
        }

        if (channelMask.X > 0.5f && MatchesBucket(r)) return true;
        if (channelMask.Y > 0.5f && MatchesBucket(g)) return true;
        if (channelMask.Z > 0.5f && MatchesBucket(b)) return true;
        return false;
    }

    /// <summary>
    /// Bakes UE5 Companion procedural eye & special head/face shaders onto BaseColor (UV0) for all 109 pets:
    /// - M_AutoMeow_Eyes (Kyo): bakes glowing cyan default expression from Flipbook.EyesTexture onto visor UV0 box.
    /// - MI_AnimalEyes_Parent_Global (Puss in Boots, Empress, etc.): composites T_Eye_Iris + Sclera/Iris/Pupil colors
    ///   + pupil_shape/pupil_size + glossy highlight onto each eye's exact UV0 island.
    /// - MI_Companion_Eyes_Parent / MI_SK_Eyes_Base_V1 / MI_PolarBlind_Eyes (31+ Sidekicks): tints grayscale iris
    ///   regions inside each eye's UV circle with EyeTintColor/EyeTintColor2 while preserving black pupils.
    /// - Emissive-driven eyes (LavaRex, DustyWing, RareKrow): bakes glowing Emissive mask * tint onto BaseColor + Emissive.
    /// - Procedural Slurp head (BandSoda): bakes glowing cyan Slurp dome + dark glossy eyes + mouth from UV1 tiles.
    /// - Eye-line overlay cards (ShadowLap) & untextured procedural graffiti sprite cards (NibbleMoss).
    /// </summary>
    private static void TryBakeCompanionEyeMaterial<TVertex>(
        UMaterialInterface sectionRawMat,
        MaterialBuilder matBuilder,
        MeshLodDto<TVertex> lod,
        MeshSectionDto section,
        ExportOptions options,
        Action<string, byte[]>? onDilatedEyeBaked = null) where TVertex : struct, IMeshVertex
    {
        if (sectionRawMat is not UMaterialInstanceConstant) return;
        var matNameLower = sectionRawMat.Name.ToLowerInvariant();
        bool isNamedEye = matNameLower.Contains("eye") || matNameLower.Contains("iris");
        bool isSpecialNonEye = matNameLower.Contains("slurp")
            || matNameLower.Contains("bandsoda_head")
            || matNameLower.Contains("bodyaccextra")
            || matNameLower.Contains("graffitioutline")
            || matNameLower.Contains("graffitisprites");
        if (!isNamedEye && !isSpecialNonEye)
            return;

        // Avoid re-baking the same cached MaterialBuilder twice
        var existingImg = matBuilder.GetChannel(KnownChannel.BaseColor)?.Texture?.PrimaryImage;
        if (existingImg is not null && existingImg.Name is { } en
            && (en.EndsWith("_BakedEye", StringComparison.Ordinal) || en.EndsWith("_BakedSlurp", StringComparison.Ordinal)))
            return;

        var hTex = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
        var hVec = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
        var hScal = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
        CollectMaterialInstanceChainParams(sectionRawMat, hTex, hVec, hScal);

        static Vector3 LinearToSrgbEye(FLinearColor c) => new(
            MathF.Pow(Math.Clamp(c.R, 0f, 1f), 1f / 2.2f),
            MathF.Pow(Math.Clamp(c.G, 0f, 1f), 1f / 2.2f),
            MathF.Pow(Math.Clamp(c.B, 0f, 1f), 1f / 2.2f)
        );

        // Special Case A: Untextured procedural graffiti sprite/outline cards (Companion_NibbleMoss)
        if ((matNameLower.Contains("graffitioutline") || matNameLower.Contains("graffitisprites"))
            && existingImg is null)
        {
            matBuilder.WithBaseColor(new Vector4(0.4f, 0.65f, 0.42f, 0.0f))
                .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
            return;
        }

        // Special Case B: ShadowLap eye-outline mask card (Flipbook Eye Lines Tex stores crisp outline in Red channel on black)
        if (hTex.TryGetValue("Flipbook Eye Lines Tex", out var lineTex))
        {
            try
            {
                var linePng = MaterialTextureConverter.Encode(new FMaterialTexture(lineTex), options);
                if (linePng is { Length: > 0 })
                {
                    using var src = SixLabors.ImageSharp.Image.Load<Rgba32>(linePng);
                    for (int y = 0; y < src.Height; y++)
                    {
                        for (int x = 0; x < src.Width; x++)
                        {
                            byte mask = src[x, y].R;
                            src[x, y] = new Rgba32(18, 12, 28, mask);
                        }
                    }
                    using var ms = new MemoryStream();
                    src.SaveAsPng(ms);
                    ImageBuilder outLines = ms.ToArray();
                    outLines.Name = $"{sectionRawMat.Name}_BakedEye";
                    matBuilder.WithBaseColor(Vector4.One)
                        .WithChannelImage(KnownChannel.BaseColor, outLines)
                        .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
                }
            }
            catch { }
            return;
        }

        // Special Case C: Procedural Slurp Head with UV1-separated dark eyes & mouth (Companion_BandSoda MI_BandSoda_Head)
        if (hVec.TryGetValue("InnerColor_Eyes", out var slurpEyeIn)
            && hVec.TryGetValue("OuterColor", out var slurpOuter)
            && lod.ExtraUvs.Length > 0)
        {
            try
            {
                var outerRgb = LinearToSrgbEye(slurpOuter);
                var innerRgb = hVec.TryGetValue("InnerColor", out var si) ? LinearToSrgbEye(si) : outerRgb * 0.55f;
                var headRgb = Vector3.Lerp(innerRgb, outerRgb, 0.65f);
                var eyeInRgb = LinearToSrgbEye(slurpEyeIn);
                var eyeOutRgb = hVec.TryGetValue("OuterColor_Eyes", out var seo) ? LinearToSrgbEye(seo) : eyeInRgb;
                var eyeRgb = Vector3.Lerp(eyeInRgb, eyeOutRgb, 0.28f);
                var mouthRgb = hVec.TryGetValue("MouthColor", out var sm) ? LinearToSrgbEye(sm) : innerRgb * 0.6f;

                static Rgba32 ToRgba(Vector3 c, byte a) => new(
                    (byte)Math.Clamp(c.X * 255f, 0f, 255f),
                    (byte)Math.Clamp(c.Y * 255f, 0f, 255f),
                    (byte)Math.Clamp(c.Z * 255f, 0f, 255f),
                    a
                );

                const int sz = 512;
                using var slurpImg = new Image<Rgba32>(sz, sz, ToRgba(headRgb, 224));
                using var slurpEm = new Image<Rgba32>(sz, sz, ToRgba(headRgb * 0.45f, 255));
                var extraUv1 = lod.ExtraUvs[0];
                for (int f = 0; f < section.NumFaces; f++)
                {
                    int i0 = (int)lod.Indices[section.FirstIndex + f * 3 + 0];
                    int i1 = (int)lod.Indices[section.FirstIndex + f * 3 + 1];
                    int i2 = (int)lod.Indices[section.FirstIndex + f * 3 + 2];
                    var e0 = (Vector2)extraUv1[i0];
                    var e1 = (Vector2)extraUv1[i1];
                    var e2 = (Vector2)extraUv1[i2];
                    float avgV = (e0.Y + e1.Y + e2.Y) / 3f;
                    bool isEyeTile = avgV < -0.02f; // u0_v-1 = eyes!
                    bool isMouthTile = avgV >= -0.02f && avgV < 0.98f; // u0_v0 / zero = mouth!
                    if (!isEyeTile && !isMouthTile) continue;

                    var fillCol = isEyeTile ? ToRgba(eyeRgb, 255) : ToRgba(mouthRgb, 255);
                    var emCol = isEyeTile ? new Rgba32(0, 0, 0, 255) : ToRgba(mouthRgb * 0.2f, 255);

                    var u0a = (Vector2)lod.Vertices[i0].Uv;
                    var u0b = (Vector2)lod.Vertices[i1].Uv;
                    var u0c = (Vector2)lod.Vertices[i2].Uv;
                    float ax = u0a.X * (sz - 1), ay = u0a.Y * (sz - 1);
                    float bx = u0b.X * (sz - 1), by = u0b.Y * (sz - 1);
                    float cx = u0c.X * (sz - 1), cy = u0c.Y * (sz - 1);
                    float denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
                    if (MathF.Abs(denom) < 1e-4f) continue;
                    float invDenom = 1f / denom;
                    int minX = Math.Clamp((int)MathF.Floor(MathF.Min(ax, MathF.Min(bx, cx))) - 1, 0, sz - 1);
                    int maxX = Math.Clamp((int)MathF.Ceiling(MathF.Max(ax, MathF.Max(bx, cx))) + 1, 0, sz - 1);
                    int minY = Math.Clamp((int)MathF.Floor(MathF.Min(ay, MathF.Min(by, cy))) - 1, 0, sz - 1);
                    int maxY = Math.Clamp((int)MathF.Ceiling(MathF.Max(ay, MathF.Max(by, cy))) + 1, 0, sz - 1);
                    for (int py = minY; py <= maxY; py++)
                    {
                        for (int px = minX; px <= maxX; px++)
                        {
                            float w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) * invDenom;
                            float w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) * invDenom;
                            float w2 = 1f - w0 - w1;
                            if (w0 < -0.02f || w1 < -0.02f || w2 < -0.02f) continue;
                            slurpImg[px, py] = fillCol;
                            slurpEm[px, py] = emCol;
                        }
                    }
                }

                using var ms = new MemoryStream();
                slurpImg.SaveAsPng(ms);
                ImageBuilder bImg = ms.ToArray();
                bImg.Name = $"{sectionRawMat.Name}_BakedSlurp";

                using var ems = new MemoryStream();
                slurpEm.SaveAsPng(ems);
                ImageBuilder eImg = ems.ToArray();
                eImg.Name = $"{sectionRawMat.Name}_BakedSlurpEmissive";

                matBuilder.WithBaseColor(Vector4.One)
                    .WithChannelImage(KnownChannel.BaseColor, bImg)
                    .WithChannelImage(KnownChannel.Emissive, eImg)
                    .WithEmissive(Vector3.One, 0.75f)
                    .WithMetallicRoughness(0.05f, 0.12f)
                    .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
            }
            catch { }
            return;
        }

        if (!isNamedEye) return;

        // Compute section UV0 islands (handles single full-UV eyes and Fortnite's stacked R/L eye UV boxes)
        float uMin = float.MaxValue, uMax = float.MinValue, vMin = float.MaxValue, vMax = float.MinValue;
        for (int f = 0; f < section.NumFaces; f++)
        {
            for (int k = 0; k < 3; k++)
            {
                var uv = (Vector2)lod.Vertices[lod.Indices[section.FirstIndex + f * 3 + k]].Uv;
                if (uv.X < uMin) uMin = uv.X;
                if (uv.X > uMax) uMax = uv.X;
                if (uv.Y < vMin) vMin = uv.Y;
                if (uv.Y > vMax) vMax = uv.Y;
            }
        }
        if (uMax <= uMin || vMax <= vMin) return;

        // Case 0A: Visor / Screen Flipbook Eyes with UV0 only (Companion_AutoMeow Kyo -> M_AutoMeow_Eyes)
        if (hTex.TryGetValue("Flipbook.EyesTexture", out var visorEyesTex)
            && lod.ExtraUvs.Length == 0
            && (matNameLower.Contains("automeow") || hVec.ContainsKey("Visor_MaskTintColor") || existingImg is null))
        {
            try
            {
                var fbPng = MaterialTextureConverter.Encode(new FMaterialTexture(visorEyesTex), options);
                if (fbPng is { Length: > 0 })
                {
                    using var fbImg = SixLabors.ImageSharp.Image.Load<Rgba32>(fbPng);
                    int rows = Math.Clamp((int)MathF.Round(hScal.TryGetValue("Flipbook.EyesRowCount", out var r) ? r : 3f), 1, 8);
                    int cols = Math.Clamp((int)MathF.Round(hScal.TryGetValue("Flipbook.EyesColumnCount", out var c) ? c : 3f), 1, 8);
                    int cellIdx = 0;
                    if (hVec.TryGetValue("Flipbook.EyesRemap_0-3", out var er))
                        cellIdx = Math.Clamp((int)MathF.Round(er.R), 0, rows * cols - 1);
                    int cCol = cellIdx % cols;
                    int cRow = (cellIdx / cols) % rows;

                    var eyeGlowRgb = hVec.TryGetValue("EyeTintColor", out var et) ? LinearToSrgbEye(et) : new Vector3(0.55f, 1f, 1f);
                    var visorBgRgb = hVec.TryGetValue("Visor_MaskTintColor", out var vt) ? LinearToSrgbEye(vt) * 0.16f : new Vector3(0.02f, 0.06f, 0.12f);

                    const int sz = 1024;
                    var bgRgba = new Rgba32(
                        (byte)Math.Clamp(visorBgRgb.X * 255f, 0f, 255f),
                        (byte)Math.Clamp(visorBgRgb.Y * 255f, 0f, 255f),
                        (byte)Math.Clamp(visorBgRgb.Z * 255f, 0f, 255f),
                        255);
                    using var outBase = new Image<Rgba32>(sz, sz, bgRgba);
                    using var outEm = new Image<Rgba32>(sz, sz, new Rgba32(0, 0, 0, 255));

                    int x0 = Math.Clamp((int)MathF.Floor(uMin * sz), 0, sz - 1);
                    int x1 = Math.Clamp((int)MathF.Ceiling(uMax * sz), 0, sz - 1);
                    int y0 = Math.Clamp((int)MathF.Floor(vMin * sz), 0, sz - 1);
                    int y1 = Math.Clamp((int)MathF.Ceiling(vMax * sz), 0, sz - 1);
                    float uSpanBox = MathF.Max(uMax - uMin, 0.01f);
                    float vSpanBox = MathF.Max(vMax - vMin, 0.01f);

                    for (int py = y0; py <= y1; py++)
                    {
                        float v = (py + 0.5f) / sz;
                        float lv = (v - vMin) / vSpanBox;
                        // Fit crisp glowing eyes centered vertically inside the visor strip
                        float cellV = (lv - 0.5f) * 0.72f + 0.5f;
                        if (cellV < 0f || cellV > 1f) continue;

                        for (int px = x0; px <= x1; px++)
                        {
                            float u = (px + 0.5f) / sz;
                            float lu = (u - uMin) / uSpanBox;
                            float cellU = (lu - 0.5f) * 1.15f + 0.5f;
                            if (cellU < 0f || cellU > 1f) continue;

                            float su = (cCol + cellU) / cols;
                            float sv = (cRow + cellV) / rows;
                            var sp = SampleBilinear(fbImg, su, sv);
                            float mask = (sp.A / 255f) * (Math.Max(sp.R, Math.Max(sp.G, sp.B)) / 255f);
                            if (mask < 0.03f) continue;

                            var col = Vector3.Lerp(visorBgRgb, eyeGlowRgb, Math.Clamp(mask * 1.25f, 0f, 1f));
                            outBase[px, py] = new Rgba32(
                                (byte)Math.Clamp(col.X * 255f, 0f, 255f),
                                (byte)Math.Clamp(col.Y * 255f, 0f, 255f),
                                (byte)Math.Clamp(col.Z * 255f, 0f, 255f),
                                255);
                            var emCol = eyeGlowRgb * Math.Clamp(mask * 1.15f, 0f, 1f);
                            outEm[px, py] = new Rgba32(
                                (byte)Math.Clamp(emCol.X * 255f, 0f, 255f),
                                (byte)Math.Clamp(emCol.Y * 255f, 0f, 255f),
                                (byte)Math.Clamp(emCol.Z * 255f, 0f, 255f),
                                255);
                        }
                    }

                    using var ms = new MemoryStream();
                    outBase.SaveAsPng(ms);
                    ImageBuilder bakedVisor = ms.ToArray();
                    bakedVisor.Name = $"{sectionRawMat.Name}_BakedEye";

                    using var ems = new MemoryStream();
                    outEm.SaveAsPng(ems);
                    ImageBuilder bakedVisorEm = ems.ToArray();
                    bakedVisorEm.Name = $"{sectionRawMat.Name}_BakedEyeEmissive";

                    matBuilder.WithBaseColor(Vector4.One)
                        .WithChannelImage(KnownChannel.BaseColor, bakedVisor)
                        .WithChannelImage(KnownChannel.Emissive, bakedVisorEm)
                        .WithEmissive(Vector3.One, 1.45f)
                        .WithMetallicRoughness(0.15f, 0.08f);
                }
            }
            catch { }
            return;
        }

        var islands = new List<(float U0, float U1, float V0, float V1)>();
        float uSpan = uMax - uMin;
        float vSpan = vMax - vMin;
        if (vSpan > uSpan * 1.45f)
        {
            float vMid = 0.5f * (vMin + vMax);
            islands.Add((uMin, uMax, vMin, vMid));
            islands.Add((uMin, uMax, vMid, vMax));
        }
        else if (uSpan > vSpan * 1.45f)
        {
            float uMid = 0.5f * (uMin + uMax);
            islands.Add((uMin, uMid, vMin, vMax));
            islands.Add((uMid, uMax, vMin, vMax));
        }
        else
        {
            islands.Add((uMin, uMax, vMin, vMax));
        }

        // Case 1: MI_AnimalEyes_Parent_Global (Puss in Boots, Empress, etc.)
        bool isAnimalEyes = hTex.ContainsKey("T_Eye_Iris")
            || hVec.ContainsKey("AnimalEyes_lris_Color_Primary")
            || hVec.ContainsKey("AnimalEyes_Iris_Color_Primary");
        if (isAnimalEyes)
        {
            try
            {
                var scleraCol = hVec.TryGetValue("AnimalEyes_Sclera_Color_Primary", out var sc)
                    ? LinearToSrgbEye(sc) : new Vector3(0.92f, 0.90f, 0.86f);
                var irisPri = hVec.TryGetValue("AnimalEyes_lris_Color_Primary", out var ip1)
                    ? LinearToSrgbEye(ip1)
                    : (hVec.TryGetValue("AnimalEyes_Iris_Color_Primary", out var ip2)
                        ? LinearToSrgbEye(ip2) : new Vector3(0.35f, 0.65f, 0.25f));
                var irisSec = hVec.TryGetValue("AnimalEyes_lris_Color_Secondary", out var is1)
                    ? LinearToSrgbEye(is1)
                    : (hVec.TryGetValue("AnimalEyes_Iris_Color_Secondary", out var is2)
                        ? LinearToSrgbEye(is2) : Vector3.Clamp(irisPri * 1.35f, Vector3.Zero, Vector3.One));
                var pupilCol = hVec.TryGetValue("AnimalEyes_Pupil_Color_Primary", out var pc)
                    ? LinearToSrgbEye(pc) : new Vector3(0.02f, 0.02f, 0.02f);

                float rawIrisRad = hScal.TryGetValue("AnimalEyes_Iris_Mask_Radius", out var ir) ? ir : 0.30f;
                float irisRad = Math.Clamp(rawIrisRad * 2.15f, 0.42f, 0.82f);
                float pupilSize = hScal.TryGetValue("pupil_size", out var ps) ? ps : 0.65f;
                float pupilShape = hScal.TryGetValue("pupil_shape", out var psh) ? psh : 0.75f;
                float pupilRadY = irisRad * Math.Clamp(pupilSize * 0.56f, 0.20f, 0.62f);
                float pupilRadX = pupilRadY * Math.Clamp(0.45f + 0.55f * pupilShape, 0.35f, 1.0f);

                SixLabors.ImageSharp.Image<SixLabors.ImageSharp.PixelFormats.Rgba32>? irisImg = null;
                try
                {
                    if (hTex.TryGetValue("T_Eye_Iris", out var irisTex))
                    {
                        var png = MaterialTextureConverter.Encode(new FMaterialTexture(irisTex), options);
                        if (png is { Length: > 0 })
                            irisImg = SixLabors.ImageSharp.Image.Load<SixLabors.ImageSharp.PixelFormats.Rgba32>(png);
                    }

                    const int texSize = 1024;
                    using var outImg = new SixLabors.ImageSharp.Image<SixLabors.ImageSharp.PixelFormats.Rgba32>(
                        texSize,
                        texSize,
                        new SixLabors.ImageSharp.PixelFormats.Rgba32(
                            (byte)Math.Clamp(scleraCol.X * 255f, 0f, 255f),
                            (byte)Math.Clamp(scleraCol.Y * 255f, 0f, 255f),
                            (byte)Math.Clamp(scleraCol.Z * 255f, 0f, 255f),
                            255
                        )
                    );

                    foreach (var (iu0, iu1, iv0, iv1) in islands)
                    {
                        float cu = 0.5f * (iu0 + iu1);
                        float cv = 0.5f * (iv0 + iv1);
                        float hu = MathF.Max(0.5f * (iu1 - iu0), 0.01f);
                        float hv = MathF.Max(0.5f * (iv1 - iv0), 0.01f);

                        int x0 = Math.Clamp((int)MathF.Floor(iu0 * texSize) - 2, 0, texSize - 1);
                        int x1 = Math.Clamp((int)MathF.Ceiling(iu1 * texSize) + 2, 0, texSize - 1);
                        int y0 = Math.Clamp((int)MathF.Floor(iv0 * texSize) - 2, 0, texSize - 1);
                        int y1 = Math.Clamp((int)MathF.Ceiling(iv1 * texSize) + 2, 0, texSize - 1);

                        for (int py = y0; py <= y1; py++)
                        {
                            float v = (py + 0.5f) / texSize;
                            float lv = (v - cv) / hv;
                            for (int px = x0; px <= x1; px++)
                            {
                                float u = (px + 0.5f) / texSize;
                                float lu = (u - cu) / hu;
                                float r = MathF.Sqrt(lu * lu + lv * lv);

                                var col = scleraCol;
                                if (r < irisRad)
                                {
                                    float rNorm = r / irisRad;
                                    float fiber = 0.55f;
                                    if (irisImg is not null)
                                    {
                                        float su = 0.5f + (lu / (2f * irisRad));
                                        float sv = 0.5f + (lv / (2f * irisRad));
                                        int sx = Math.Clamp((int)(su * irisImg.Width), 0, irisImg.Width - 1);
                                        int sy = Math.Clamp((int)(sv * irisImg.Height), 0, irisImg.Height - 1);
                                        fiber = irisImg[sx, sy].R / 255f;
                                    }

                                    // Blend inner bright secondary iris -> outer primary iris modulated by real iris fibers
                                    float radialGrad = Math.Clamp(1.0f - rNorm, 0f, 1f);
                                    var irisColor = Vector3.Lerp(irisPri, irisSec, Math.Clamp(fiber * 0.85f + radialGrad * 0.35f, 0f, 1f));
                                    // Darken limbal ring at outer edge of iris for realistic depth
                                    if (rNorm > 0.82f)
                                    {
                                        float limbal = Math.Clamp((rNorm - 0.82f) / 0.18f, 0f, 1f);
                                        irisColor = Vector3.Lerp(irisColor, irisPri * 0.25f, limbal * 0.85f);
                                    }
                                    float edgeAlpha = Math.Clamp((irisRad - r) / (irisRad * 0.08f), 0f, 1f);
                                    col = Vector3.Lerp(col, irisColor, edgeAlpha);

                                    // Pupil (supports both round and feline vertical-slit shapes)
                                    float pDist = MathF.Sqrt((lu / pupilRadX) * (lu / pupilRadX) + (lv / pupilRadY) * (lv / pupilRadY));
                                    if (pDist < 1.08f)
                                    {
                                        float pMask = Math.Clamp((1.08f - pDist) / 0.16f, 0f, 1f);
                                        col = Vector3.Lerp(col, pupilCol, pMask);
                                    }
                                }

                                // Glossy white eye specular catchlights (top-left primary + tiny bottom-right accent)
                                float h1 = MathF.Sqrt((lu + irisRad * 0.34f) * (lu + irisRad * 0.34f) + (lv + irisRad * 0.34f) * (lv + irisRad * 0.34f));
                                if (h1 < irisRad * 0.18f)
                                {
                                    float hm = Math.Clamp((irisRad * 0.18f - h1) / (irisRad * 0.06f), 0f, 1f);
                                    col = Vector3.Lerp(col, Vector3.One, hm * 0.92f);
                                }
                                float h2 = MathF.Sqrt((lu - irisRad * 0.26f) * (lu - irisRad * 0.26f) + (lv - irisRad * 0.28f) * (lv - irisRad * 0.28f));
                                if (h2 < irisRad * 0.08f)
                                {
                                    float hm2 = Math.Clamp((irisRad * 0.08f - h2) / (irisRad * 0.04f), 0f, 1f);
                                    col = Vector3.Lerp(col, Vector3.One, hm2 * 0.65f);
                                }

                                outImg[px, py] = new SixLabors.ImageSharp.PixelFormats.Rgba32(
                                    (byte)Math.Clamp(col.X * 255f, 0f, 255f),
                                    (byte)Math.Clamp(col.Y * 255f, 0f, 255f),
                                    (byte)Math.Clamp(col.Z * 255f, 0f, 255f),
                                    255
                                );
                            }
                        }
                    }

                    using var ms = new MemoryStream();
                    SixLabors.ImageSharp.ImageExtensions.SaveAsPng(outImg, ms);
                    ImageBuilder bakedImg = ms.ToArray();
                    bakedImg.Name = $"{sectionRawMat.Name}_BakedEye";
                    matBuilder.WithBaseColor(Vector4.One);
                    matBuilder.WithChannelImage(KnownChannel.BaseColor, bakedImg);
                    matBuilder.WithMetallicRoughness(0.0f, 0.08f);

                    // Also bake giant dilated puppy-eye texture (for companions with dynamic pupil_size emote curves like Puss in Boots!)
                    if (onDilatedEyeBaked is not null)
                    {
                        const int dilSize = 512;
                        using var dilImg = new SixLabors.ImageSharp.Image<SixLabors.ImageSharp.PixelFormats.Rgba32>(
                            dilSize,
                            dilSize,
                            new SixLabors.ImageSharp.PixelFormats.Rgba32(
                                (byte)Math.Clamp(scleraCol.X * 255f, 0f, 255f),
                                (byte)Math.Clamp(scleraCol.Y * 255f, 0f, 255f),
                                (byte)Math.Clamp(scleraCol.Z * 255f, 0f, 255f),
                                255
                            )
                        );
                        float dilPupilRad = irisRad * 0.87f;
                        foreach (var (iu0, iu1, iv0, iv1) in islands)
                        {
                            float cu = 0.5f * (iu0 + iu1);
                            float cv = 0.5f * (iv0 + iv1);
                            float hu = MathF.Max(0.5f * (iu1 - iu0), 0.01f);
                            float hv = MathF.Max(0.5f * (iv1 - iv0), 0.01f);
                            int x0 = Math.Clamp((int)MathF.Floor(iu0 * dilSize) - 2, 0, dilSize - 1);
                            int x1 = Math.Clamp((int)MathF.Ceiling(iu1 * dilSize) + 2, 0, dilSize - 1);
                            int y0 = Math.Clamp((int)MathF.Floor(iv0 * dilSize) - 2, 0, dilSize - 1);
                            int y1 = Math.Clamp((int)MathF.Ceiling(iv1 * dilSize) + 2, 0, dilSize - 1);

                            for (int py = y0; py <= y1; py++)
                            {
                                float lv = (((py + 0.5f) / dilSize) - cv) / hv;
                                for (int px = x0; px <= x1; px++)
                                {
                                    float lu = (((px + 0.5f) / dilSize) - cu) / hu;
                                    float r = MathF.Sqrt(lu * lu + lv * lv);
                                    var col = scleraCol;
                                    if (r < irisRad)
                                    {
                                        float rNorm = r / irisRad;
                                        var irisCol = Vector3.Lerp(irisPri * 0.65f, irisSec, Math.Clamp(1f - rNorm, 0f, 1f));
                                        float edgeAlpha = Math.Clamp((irisRad - r) / (irisRad * 0.08f), 0f, 1f);
                                        col = Vector3.Lerp(col, irisCol, edgeAlpha);

                                        // Giant round glossy dilated pupil filling ~87% of iris!
                                        float pDist = r / dilPupilRad;
                                        if (pDist < 1.05f)
                                        {
                                            float pMask = Math.Clamp((1.05f - pDist) / 0.14f, 0f, 1f);
                                            col = Vector3.Lerp(col, pupilCol, pMask);
                                        }
                                    }
                                    // Extra-bright DreamWorks puppy-eye specular catchlights!
                                    float h1 = MathF.Sqrt((lu + irisRad * 0.30f) * (lu + irisRad * 0.30f) + (lv + irisRad * 0.30f) * (lv + irisRad * 0.30f));
                                    if (h1 < irisRad * 0.25f)
                                    {
                                        float hm = Math.Clamp((irisRad * 0.25f - h1) / (irisRad * 0.08f), 0f, 1f);
                                        col = Vector3.Lerp(col, Vector3.One, hm * 0.96f);
                                    }
                                    float h2 = MathF.Sqrt((lu - irisRad * 0.24f) * (lu - irisRad * 0.24f) + (lv - irisRad * 0.26f) * (lv - irisRad * 0.26f));
                                    if (h2 < irisRad * 0.12f)
                                    {
                                        float hm2 = Math.Clamp((irisRad * 0.12f - h2) / (irisRad * 0.05f), 0f, 1f);
                                        col = Vector3.Lerp(col, Vector3.One, hm2 * 0.80f);
                                    }
                                    dilImg[px, py] = new SixLabors.ImageSharp.PixelFormats.Rgba32(
                                        (byte)Math.Clamp(col.X * 255f, 0f, 255f),
                                        (byte)Math.Clamp(col.Y * 255f, 0f, 255f),
                                        (byte)Math.Clamp(col.Z * 255f, 0f, 255f),
                                        255
                                    );
                                }
                            }
                        }
                        using var dms = new MemoryStream();
                        SixLabors.ImageSharp.ImageExtensions.SaveAsPng(dilImg, dms);
                        onDilatedEyeBaked(matBuilder.Name, dms.ToArray());
                    }
                }
                finally
                {
                    irisImg?.Dispose();
                }
            }
            catch { }
            return;
        }

        // Case 2: MI_Companion_Eyes_Parent / M_Companion_Eyes_Parent / MI_SK_Eyes_Base_V1 / MI_PolarBlind_Eyes
        // Tints neutral/grayscale iris pixels inside the eye UV circles using EyeTintColor (+ optional EyeTintColor2)
        if (hVec.TryGetValue("EyeTintColor", out var eyeTintRaw))
        {
            var tintRgb = LinearToSrgbEye(eyeTintRaw);
            bool tintIsMeaningful = MathF.Abs(tintRgb.X - 1f) + MathF.Abs(tintRgb.Y - 1f) + MathF.Abs(tintRgb.Z - 1f) > 0.12f;
            var baseContent = matBuilder.GetChannel(KnownChannel.BaseColor)?.Texture?.PrimaryImage?.Content;
            if (tintIsMeaningful && baseContent is not null && !baseContent.Value.IsEmpty)
            {
                try
                {
                    using var baseImg = SixLabors.ImageSharp.Image.Load<SixLabors.ImageSharp.PixelFormats.Rgba32>(baseContent.Value.Content.Span);
                    int bw = baseImg.Width;
                    int bh = baseImg.Height;
                    var tint2Rgb = hVec.TryGetValue("EyeTintColor2", out var et2) ? LinearToSrgbEye(et2) : tintRgb;
                    bool hasScleraTint = hVec.TryGetValue("ScleraTintColor", out var stRaw);
                    var scleraTintRgb = hasScleraTint ? LinearToSrgbEye(stRaw) : Vector3.One;
                    bool scleraTintMeaningful = hasScleraTint
                        && (MathF.Abs(scleraTintRgb.X - 1f) + MathF.Abs(scleraTintRgb.Y - 1f) + MathF.Abs(scleraTintRgb.Z - 1f) > 0.25f);

                    foreach (var (iu0, iu1, iv0, iv1) in islands)
                    {
                        float cu = 0.5f * (iu0 + iu1);
                        float cv = 0.5f * (iv0 + iv1);
                        float hu = MathF.Max(0.5f * (iu1 - iu0), 0.01f);
                        float hv = MathF.Max(0.5f * (iv1 - iv0), 0.01f);
                        int x0 = Math.Clamp((int)MathF.Floor(iu0 * bw), 0, bw - 1);
                        int x1 = Math.Clamp((int)MathF.Ceiling(iu1 * bw), 0, bw - 1);
                        int y0 = Math.Clamp((int)MathF.Floor(iv0 * bh), 0, bh - 1);
                        int y1 = Math.Clamp((int)MathF.Ceiling(iv1 * bh), 0, bh - 1);

                        for (int py = y0; py <= y1; py++)
                        {
                            float lv = (((py + 0.5f) / bh) - cv) / hv;
                            for (int px = x0; px <= x1; px++)
                            {
                                float lu = (((px + 0.5f) / bw) - cu) / hu;
                                float r = MathF.Sqrt(lu * lu + lv * lv);
                                var p = baseImg[px, py];
                                float pr = p.R / 255f, pg = p.G / 255f, pb = p.B / 255f;
                                float maxC = MathF.Max(pr, MathF.Max(pg, pb));
                                float minC = MathF.Min(pr, MathF.Min(pg, pb));
                                float sat = maxC > 0.01f ? (maxC - minC) / maxC : 0f;
                                float lum = 0.299f * pr + 0.587f * pg + 0.114f * pb;

                                // Only tint neutral/grayscale iris pixels (leaves already-colored eyes and jet-black pupils untouched!)
                                if (sat < 0.30f && lum > 0.10f)
                                {
                                    Vector3 outCol;
                                    if (r < 0.62f)
                                    {
                                        var gradTint = Vector3.Lerp(tint2Rgb, tintRgb, Math.Clamp(r / 0.62f, 0f, 1f));
                                        outCol = new Vector3(pr, pg, pb) * gradTint * 1.15f;
                                    }
                                    else if (scleraTintMeaningful)
                                    {
                                        outCol = new Vector3(pr, pg, pb) * scleraTintRgb;
                                    }
                                    else
                                    {
                                        continue;
                                    }
                                    baseImg[px, py] = new SixLabors.ImageSharp.PixelFormats.Rgba32(
                                        (byte)Math.Clamp(outCol.X * 255f, 0f, 255f),
                                        (byte)Math.Clamp(outCol.Y * 255f, 0f, 255f),
                                        (byte)Math.Clamp(outCol.Z * 255f, 0f, 255f),
                                        p.A
                                    );
                                }
                            }
                        }
                    }

                    using var ms = new MemoryStream();
                    SixLabors.ImageSharp.ImageExtensions.SaveAsPng(baseImg, ms);
                    ImageBuilder tintedEye = ms.ToArray();
                    tintedEye.Name = $"{sectionRawMat.Name}_BakedEye";
                    matBuilder.WithBaseColor(Vector4.One);
                    matBuilder.WithChannelImage(KnownChannel.BaseColor, tintedEye);
                    matBuilder.WithMetallicRoughness(0.0f, 0.12f);
                }
                catch { }
                return;
            }
            else if (!tintIsMeaningful && baseContent is not null && !baseContent.Value.IsEmpty)
            {
                // Already-painted companion eyes with near-white EyeTintColor (e.g. Companion_HeadWhale):
                // reset any accidental dark tint factor so the eyes remain bright and crisp!
                matBuilder.WithBaseColor(Vector4.One);
                matBuilder.WithMetallicRoughness(0.0f, 0.12f);
                return;
            }
        }

        // Case 3: Emissive-driven Companion Eyes (Companion_LavaRex, Companion_DustyWing, Companion_RareKrow)
        // where BaseColor is flat white or dead black and the actual glowing irises/orbs live in the Emissive texture!
        if (hTex.TryGetValue("Emissive", out var emEyeTex))
        {
            FLinearColor emTintRaw = new(1f, 0.35f, 0.05f, 1f);
            bool hasEmTint = false;
            if (hVec.TryGetValue("AdvancedEmissiveColor", out var aec) && (aec.R + aec.G + aec.B) > 0.05f)
            {
                emTintRaw = aec;
                hasEmTint = true;
            }
            else if (hVec.TryGetValue("EmissiveTint2", out var et2) && (et2.R + et2.G + et2.B) > 0.05f)
            {
                emTintRaw = et2;
                hasEmTint = true;
            }
            else if (hVec.TryGetValue("EmissiveTint", out var et1) && (et1.R + et1.G + et1.B) > 0.05f)
            {
                emTintRaw = et1;
                hasEmTint = true;
            }

            if (hasEmTint)
            {
                try
                {
                    var emPng = MaterialTextureConverter.Encode(new FMaterialTexture(emEyeTex), options);
                    var baseContent = matBuilder.GetChannel(KnownChannel.BaseColor)?.Texture?.PrimaryImage?.Content;
                    if (emPng is { Length: > 0 } && baseContent is not null && !baseContent.Value.IsEmpty)
                    {
                        using var emImg = SixLabors.ImageSharp.Image.Load<Rgba32>(emPng);
                        using var baseImg = SixLabors.ImageSharp.Image.Load<Rgba32>(baseContent.Value.Content.Span);
                        int bw = baseImg.Width;
                        int bh = baseImg.Height;

                        float maxLin = MathF.Max(1f, MathF.Max(emTintRaw.R, MathF.Max(emTintRaw.G, emTintRaw.B)));
                        var emColorSrgb = new Vector3(
                            MathF.Pow(Math.Clamp(emTintRaw.R / maxLin, 0f, 1f), 1f / 2.2f),
                            MathF.Pow(Math.Clamp(emTintRaw.G / maxLin, 0f, 1f), 1f / 2.2f),
                            MathF.Pow(Math.Clamp(emTintRaw.B / maxLin, 0f, 1f), 1f / 2.2f)
                        );
                        // Also blend subtle yellow-hot core for fiery eyes (LavaRex / DustyWing)
                        var hotCoreSrgb = Vector3.Lerp(emColorSrgb, new Vector3(1f, 0.92f, 0.45f), 0.55f);
                        using var outEmImg = new Image<Rgba32>(bw, bh, new Rgba32(0, 0, 0, 255));

                        int x0 = Math.Clamp((int)MathF.Floor(uMin * bw) - 2, 0, bw - 1);
                        int x1 = Math.Clamp((int)MathF.Ceiling(uMax * bw) + 2, 0, bw - 1);
                        int y0 = Math.Clamp((int)MathF.Floor(vMin * bh) - 2, 0, bh - 1);
                        int y1 = Math.Clamp((int)MathF.Ceiling(vMax * bh) + 2, 0, bh - 1);

                        for (int py = y0; py <= y1; py++)
                        {
                            int ey = Math.Clamp((int)((long)py * emImg.Height / bh), 0, emImg.Height - 1);
                            for (int px = x0; px <= x1; px++)
                            {
                                int ex = Math.Clamp((int)((long)px * emImg.Width / bw), 0, emImg.Width - 1);
                                var ep = emImg[ex, ey];
                                float mask = (0.299f * ep.R + 0.587f * ep.G + 0.114f * ep.B) / 255f;
                                // Dark pupil/shadow around glowing iris/orb stays deep dark charcoal!
                                var glowCol = mask > 0.72f
                                    ? Vector3.Lerp(emColorSrgb, hotCoreSrgb, Math.Clamp((mask - 0.72f) / 0.28f, 0f, 1f))
                                    : emColorSrgb * Math.Clamp(mask * 1.35f, 0f, 1f);
                                // Dark base behind emissive eye mask so bright white Diffuse (LavaRex) doesn't wash out pupils!
                                var darkSclera = new Vector3(0.06f, 0.03f, 0.02f);
                                var finalBase = Vector3.Lerp(darkSclera, glowCol, Math.Clamp(mask * 1.25f, 0f, 1f));
                                baseImg[px, py] = new Rgba32(
                                    (byte)Math.Clamp(finalBase.X * 255f, 0f, 255f),
                                    (byte)Math.Clamp(finalBase.Y * 255f, 0f, 255f),
                                    (byte)Math.Clamp(finalBase.Z * 255f, 0f, 255f),
                                    255);
                                var finalEm = glowCol * Math.Clamp(mask, 0f, 1f);
                                outEmImg[px, py] = new Rgba32(
                                    (byte)Math.Clamp(finalEm.X * 255f, 0f, 255f),
                                    (byte)Math.Clamp(finalEm.Y * 255f, 0f, 255f),
                                    (byte)Math.Clamp(finalEm.Z * 255f, 0f, 255f),
                                    255);
                            }
                        }

                        using var ms = new MemoryStream();
                        baseImg.SaveAsPng(ms);
                        ImageBuilder bakedBase = ms.ToArray();
                        bakedBase.Name = $"{sectionRawMat.Name}_BakedEye";

                        using var ems = new MemoryStream();
                        outEmImg.SaveAsPng(ems);
                        ImageBuilder bakedEm = ems.ToArray();
                        bakedEm.Name = $"{sectionRawMat.Name}_BakedEyeEmissive";

                        matBuilder.WithBaseColor(Vector4.One)
                            .WithChannelImage(KnownChannel.BaseColor, bakedBase)
                            .WithChannelImage(KnownChannel.Emissive, bakedEm)
                            .WithEmissive(Vector3.One, 1.55f)
                            .WithMetallicRoughness(0.0f, 0.12f);
                    }
                }
                catch { }
            }
        }
    }

    private static bool IsHiddenCullMaterial(UMaterialInterface? mat)
    {
        if (mat is null) return false;
        UMaterialInterface? cur = mat;
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (int d = 0; d < 4 && cur is not null; d++)
        {
            if (!visited.Add(cur.GetPathName())) break;
            var n = cur.Name.ToLowerInvariant();
            if (n.Contains("vertexcrunch")
                || n == "m_empty" || n == "mi_empty"
                || n.Contains("nullmaterial")
                || n == "worldgridmaterial"
                || n == "m_invisible" || n == "mi_invisible")
                return true;
            UMaterialInterface? next = null;
            if (cur is UMaterialInstance mi && mi.Parent is not null)
            {
                try { mi.Parent.TryLoad<UMaterialInterface>(out next); } catch { }
            }
            cur = next;
        }
        return false;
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
        bool isSkinned,
        Action<string, byte[]>? onDilatedEyeBaked = null) where TVertex : struct, IMeshVertex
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

            UMaterialInterface? origSectionRawMat = overrideMat;
            if (origSectionRawMat is null && slot?.Material is { } slotRef && !slotRef.IsNull)
            {
                try { slotRef.TryLoad<UMaterialInterface>(out origSectionRawMat); } catch { }
            }
            UMaterialInterface? sectionRawMat = origSectionRawMat;
            if (variantState is not null && sectionRawMat is not null)
            {
                var swapped = variantState.TrySwapMaterial(sectionRawMat);
                if (swapped is not null) sectionRawMat = swapped;
            }

            // Skip mesh sections intentionally hidden via Fortnite's VertexCrunch / Empty cull materials
            // (used by 51+ Sidekicks & skins for Outfit:Off / Hat:Off / Feather:Off toggles!).
            if (IsHiddenCullMaterial(sectionRawMat))
            {
                continue;
            }

            // If this head material uses UE5 2D Flipbook Face layers or 3D ToonFE vertex-color eyes,
            // bake them directly onto BaseColor (UV0) using this section's exact triangle UV0->UV1 map!
            if (isSkinned && lod.ExtraUvs.Length > 0 && sectionRawMat is not null)
            {
                TryBakeFlipbookFaceOntoMaterial(sectionRawMat, mat, lod, section, options);
            }
            if (isSkinned && sectionRawMat is not null)
            {
                TryBakeThinFilmFoilOntoMaterial(sectionRawMat, mat, options);
                TryApplySpriteGradientTint(sectionRawMat, mat);
            }

            // Bake procedural Companion Eye shaders (MI_AnimalEyes_Parent_Global, MI_Companion_Eyes_Parent,
            // MI_SK_Eyes_Base_V1, MI_PolarBlind_Eyes, M_AutoMeow_Eyes) so pets never have white/blank eyes!
            if (isSkinned && sectionRawMat is not null)
            {
                TryBakeCompanionEyeMaterial(sectionRawMat, mat, lod, section, options, onDilatedEyeBaked);
            }

            // Hide untextured VFX ribbon/flame-trail meshes (e.g. MI_Character_EmberGown_Flame_Trail_01..05)
            // so they don't render as opaque white/grey placeholder strips on character skins.
            if (sectionRawMat is not null && mat.GetChannel(KnownChannel.BaseColor)?.Texture?.PrimaryImage is null)
            {
                var mnLow = sectionRawMat.Name.ToLowerInvariant();
                if (mnLow.Contains("flame_trail") || mnLow.Contains("fire_trail") || mnLow.Contains("vfx_trail") || mnLow.Contains("energy_trail"))
                {
                    mat.WithBaseColor(new Vector4(1f, 0.55f, 0.15f, 0f))
                        .WithAlpha(SharpGLTF.Materials.AlphaMode.BLEND);
                }
            }

            // Read UE5 Hide Element 01..06 vertex-color filter (both base material params and
            // VariantMaterialParams overrides such as Companion Outfit:Off / Beard:Off / Hat:Off).
            List<float>? hiddenBuckets = null;
            Vector3 hideMask = new Vector3(1f, 1f, 0f);
            if (colors is not null && sectionRawMat is not null)
            {
                var hTex = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
                var hVec = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
                var hScal = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
                if (sectionRawMat is UMaterialInstanceConstant)
                {
                    CollectMaterialInstanceChainParams(sectionRawMat, hTex, hVec, hScal);
                }

                bool hasExplicitVariantHide = false;
                if (variantState is not null)
                {
                    void MergeVariantFloatParams(MaterialParamPatch? mp)
                    {
                        if (mp is null) return;
                        foreach (var kv in mp.FloatParams)
                        {
                            hScal[kv.Key] = kv.Value;
                            if (kv.Key.StartsWith("Hide Element", StringComparison.OrdinalIgnoreCase) && kv.Value >= 0.5f)
                                hasExplicitVariantHide = true;
                        }
                    }
                    MergeVariantFloatParams(variantState.TryGetParamPatch(origSectionRawMat));
                    if (!ReferenceEquals(sectionRawMat, origSectionRawMat))
                        MergeVariantFloatParams(variantState.TryGetParamPatch(sectionRawMat));
                }

                var candidateBuckets = BuildHiddenToonBuckets(hScal, hVec, out hideMask);
                if (candidateBuckets.Count > 0)
                {
                    if (hasExplicitVariantHide)
                    {
                        // Variant explicitly hides this element (e.g. Beard:Off, Outfit:Off, Hat:Off),
                        // so hiding 100% of triangles in a dedicated accessory section is intentional!
                        hiddenBuckets = candidateBuckets;
                    }
                    else
                    {
                        // Base material safety check: only enable filtering if at least 1 triangle survives
                        int visibleCount = 0;
                        for (int jf = 0; jf < section.NumFaces; jf++)
                        {
                            var fi0 = lod.Indices[section.FirstIndex + jf * 3 + 0];
                            var fi1 = lod.Indices[section.FirstIndex + jf * 3 + 1];
                            var fi2 = lod.Indices[section.FirstIndex + jf * 3 + 2];
                            if (!IsHiddenToonTriangle(colors[fi0], colors[fi1], colors[fi2], candidateBuckets, hideMask))
                            {
                                visibleCount++;
                                break;
                            }
                        }
                        if (visibleCount > 0) hiddenBuckets = candidateBuckets;
                    }
                }
            }

            var prim = builder.UsePrimitive(mat);
            for (int j = 0; j < section.NumFaces; j++)
            {
                var idx0 = lod.Indices[section.FirstIndex + j * 3 + 0];
                var idx1 = lod.Indices[section.FirstIndex + j * 3 + 1];
                var idx2 = lod.Indices[section.FirstIndex + j * 3 + 2];

                if (colors is not null && hiddenBuckets is not null
                    && IsHiddenToonTriangle(colors[idx0], colors[idx1], colors[idx2], hiddenBuckets, hideMask))
                {
                    continue;
                }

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
        string outputGlbPath,
        List<ResolvedMeshPart>? extraToyProps = null,
        PoseAssetData? baseEmotePoseAsset = null)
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

        // Pre-evaluate Emote facial FloatCurves (`l_blink_pose`, `l_smile_pose`, `jaw_open_pose`, `ctrl_expressions_*`, etc.)
        // directly via Fortnite's Base Head UPoseAsset so they compose cleanly ON TOP OF any static/animated facial bone tracks!
        var emoteFloatCurves = ExtractSequenceFloatCurves(animAsset, out _);

        // Stitch all montage segments sequentially along time with strict monotonic timestamps,
        // quaternion hemisphere continuity, and full UPoseAsset facial curve baking!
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
                bool isFaceBone = IsFacialBoneName(bName);
                bool hasPoseForBone = isFaceBone && baseEmotePoseAsset is not null && emoteFloatCurves.Count > 0;
                if (!track.HasKeys() && !hasPoseForBone) continue;

                var basePose = bonePoses[b];
                var rotCurve = (track.KeyQuat.Length > 0 || hasPoseForBone) ? node.UseRotation(clipName) : null;
                var posCurve = (track.KeyPos.Length > 0 || hasPoseForBone) ? node.UseTranslation(clipName) : null;

                for (int f = 0; f < numFrames; f += step)
                {
                    float localSec = f / fps;
                    if (localSec > segLen + 0.001f) break;
                    float timeSec = segStart + localSec;

                    var q = basePose.Rotation;
                    var p = basePose.Translation;
                    var s = basePose.Scale3D;
                    if (track.HasKeys())
                        track.GetBoneTransform(f, numFrames, ref q, ref p, ref s);

                    if (hasPoseForBone)
                    {
                        var framePoseMap = EvaluatePoseAssetAtTime(baseEmotePoseAsset!, emoteFloatCurves, timeSec);
                        if (framePoseMap.TryGetValue(bName, out var pd))
                        {
                            q = pd.DeltaRot * q;
                            q.Normalize();
                            p = p + pd.DeltaPos;
                        }
                    }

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

        // Optional dedicated Facial / Face slot track (some emotes author expressions in a separate montage slot)
        var facialSlotSeqs = animSet.Sequences
            .Where(s => s.NumFrames > 0
                && s.Tracks.Count > 0
                && ((s.SlotName ?? "").Contains("Facial", StringComparison.OrdinalIgnoreCase)
                    || (s.SlotName ?? "").Contains("Face", StringComparison.OrdinalIgnoreCase)))
            .OrderBy(s => s.StartPos)
            .ToList();
        if (facialSlotSeqs.Count > 0)
        {
            float fCursor = 0f;
            foreach (var fSeq in facialSlotSeqs)
            {
                float fps = fSeq.FramesPerSecond > 1.0f ? fSeq.FramesPerSecond : 30.0f;
                int numFrames = Math.Max(1, fSeq.NumFrames);
                float segStart = fSeq.StartPos > fCursor + 0.01f ? fSeq.StartPos : fCursor;
                float availDur = MathF.Max(1f / fps, numFrames / fps);
                float segLen = fSeq.AnimEndTime > 0.01f ? MathF.Min(fSeq.AnimEndTime, availDur) : availDur;
                int step = fps > 45.0f ? 2 : 1;

                int trackLimit = Math.Min(fSeq.Tracks.Count, boneCount);
                for (int b = 0; b < trackLimit; b++)
                {
                    var node = boneNodes[b];
                    if (node is null) continue;
                    var bName = boneInfos[b].Name.Text;
                    if (!IsFacialBoneName(bName)) continue;
                    var track = fSeq.Tracks[b];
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
                                gq = new Quaternion(-gq.X, -gq.Y, -gq.Z, -gq.W);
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
                fCursor = segStart + segLen;
            }
        }

        // Serialize compact `faceCurves` into `emoteMetadata` AND bake any remaining PoseAsset facial bones
        // that were absent from `seq.Tracks` onto the Emote skeleton!
        var faceCurvesJson = new JsonObject();
        if (emoteFloatCurves.Count > 0 && totalDuration > 0.05f)
        {
            foreach (var kv in emoteFloatCurves)
            {
                var cn = kv.Key;
                if (cn.Contains("backpack", StringComparison.OrdinalIgnoreCase)
                    || cn.Equals("mask_geo", StringComparison.OrdinalIgnoreCase)
                    || cn.Equals("bypass_poseasset", StringComparison.OrdinalIgnoreCase)
                    || cn.Equals("isemote", StringComparison.OrdinalIgnoreCase))
                    continue;
                if (kv.Value.Count == 0) continue;
                float maxAbs = kv.Value.Max(k => MathF.Abs(k.Value));
                if (maxAbs < 0.015f) continue;

                var cArr = new JsonArray();
                float sampleDt = 1f / 15f;
                for (float ts = 0f; ts <= totalDuration + 0.001f; ts += sampleDt)
                {
                    float v = SampleFloatCurve(kv.Value, ts);
                    cArr.Add(MathF.Round(v, 3));
                }
                if (cArr.Count > 0)
                    faceCurvesJson[cn.ToLowerInvariant()] = cArr;
            }

            if (baseEmotePoseAsset is not null && faceCurvesJson.Count > 0)
            {
                float sampleDt = 1f / 15f;
                var evalTimes = new List<float>();
                for (float ts = 0f; ts <= totalDuration + 0.001f; ts += sampleDt)
                    evalTimes.Add(ts);

                var poseFrames = new Dictionary<string, (FQuat DeltaRot, FVector DeltaPos)>[evalTimes.Count];
                var poseBones = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (int fi = 0; fi < evalTimes.Count; fi++)
                {
                    var dMap = EvaluatePoseAssetAtTime(baseEmotePoseAsset, emoteFloatCurves, evalTimes[fi]);
                    poseFrames[fi] = dMap;
                    foreach (var bn in dMap.Keys) poseBones.Add(bn);
                }

                // Map bone name -> index in boneNodes
                var boneIdxByName = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
                for (int bi = 0; bi < boneCount; bi++)
                {
                    boneIdxByName.TryAdd(boneInfos[bi].Name.Text, bi);
                }

                foreach (var pBone in poseBones)
                {
                    if (!boneIdxByName.TryGetValue(pBone, out int bi)) continue;
                    var node = boneNodes[bi];
                    if (node is null) continue;
                    // Only write PoseAsset-baked curves for facial bones that didn't already get heavy direct track keys
                    if (lastRotTime[bi] >= 0f && lastPosTime[bi] >= 0f) continue;

                    var baseQ = ToGltfQuaternion(bonePoses[bi].Rotation);
                    var baseP = (Vector3)Gltf.SwapYZ(bonePoses[bi].Translation * UnitScale);
                    var rCurve = lastRotTime[bi] < 0f ? node.UseRotation(clipName) : null;
                    var pCurve = lastPosTime[bi] < 0f ? node.UseTranslation(clipName) : null;
                    Quaternion? prevQ = null;

                    for (int fi = 0; fi < evalTimes.Count; fi++)
                    {
                        float ts = evalTimes[fi];
                        Quaternion outQ = baseQ;
                        Vector3 outP = baseP;
                        if (poseFrames[fi].TryGetValue(pBone, out var pd))
                        {
                            var gDQ = ToGltfQuaternion(pd.DeltaRot);
                            outQ = Quaternion.Normalize(gDQ * baseQ);
                            var gDP = (Vector3)Gltf.SwapYZ(pd.DeltaPos * UnitScale);
                            if (float.IsFinite(gDP.X) && float.IsFinite(gDP.Y) && float.IsFinite(gDP.Z))
                                outP = baseP + gDP;
                        }
                        if (rCurve is not null)
                        {
                            if (prevQ.HasValue && Quaternion.Dot(prevQ.Value, outQ) < 0f)
                                outQ = new Quaternion(-outQ.X, -outQ.Y, -outQ.Z, -outQ.W);
                            prevQ = outQ;
                            rCurve.SetPoint(ts, outQ);
                        }
                        pCurve?.SetPoint(ts, outP);
                    }
                }
            }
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

                    // Optional synchronized prop animation (e.g. FearCatch speeder/thermos, Stiltin' stilts, Claymore sword!)
                    List<CAnimSequence>? propAnimSeqs = null;
                    float propTotalDur = 0f;
                    UAnimationAsset? loadedPropAnimAsset = null;
                    if (TryLoadReferencedObject<UAnimationAsset>(target, "SkeletalMeshPropAnimation", out var propAnimAsset)
                        && propAnimAsset is not null)
                    {
                        loadedPropAnimAsset = propAnimAsset;
                        try
                        {
                            var (pSet, _) = ConvertAnimsResilient(propAnimAsset);
                            var validPropSeqs = pSet.Sequences
                                .Where(s => !s.IsAdditive && s.NumFrames > 0 && s.Tracks.Count > 0)
                                .OrderBy(s => s.StartPos)
                                .ToList();
                            if (validPropSeqs.Count == 0)
                                validPropSeqs = pSet.Sequences.Where(s => s.NumFrames > 0 && s.Tracks.Count > 0).ToList();
                            if (validPropSeqs.Count > 0)
                            {
                                propAnimSeqs = validPropSeqs;
                                propTotalDur = pSet.TotalAnimTime > 0.05f
                                    ? pSet.TotalAnimTime
                                    : validPropSeqs.Sum(s => s.AnimEndTime > 0.01f ? s.AnimEndTime : s.NumFrames / (s.FramesPerSecond > 1f ? s.FramesPerSecond : 30f));
                            }
                        }
                        catch { }
                    }

                    // CRITICAL TIMELINE SYNC:
                    // Many Fortnite prop montages (e.g. Emote_FearCatch_CMM_Prop_FE_M, 7.2s) are authored
                    // across the FULL character montage timeline (t=0..7.2s) even though SpawnProp triggers at t=0.333s!
                    // Shifting them by +startTime caused 10-frame lag between the character's hands and the prop.
                    float effectivePropStartOffset =
                        (propTotalDur > 0.05f && totalDuration > 0.1f && propTotalDur >= totalDuration - 0.15f)
                            ? 0f
                            : startTime;
                    float effectivePropMaxDur = effectivePropStartOffset <= 0.001f ? totalDuration : duration;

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

                                // Sample ALL segments of synchronized prop bone keyframes (rot + pos + scale!) onto the clip timeline!
                                if (propAnimSeqs is not null && propAnimSeqs.Count > 0)
                                {
                                    ApplyPropAnimationsToNodes(
                                        propAnimSeqs,
                                        pDto.Bones,
                                        propJoints,
                                        clipName,
                                        effectivePropStartOffset,
                                        effectivePropMaxDur
                                    );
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

                    // Also extract timed Niagara / Particle VFX notifies embedded inside SkeletalMeshPropAnimation
                    // (e.g. FearCatch GhostBeam, Thrusters, Ghost, PropSpawn live on the prop montage!)
                    if (loadedPropAnimAsset is not null
                        && loadedPropAnimAsset.TryGetValue(out FStructFallback[] propNotifies, "Notifies")
                        && propNotifies is not null)
                    {
                        foreach (var pn in propNotifies)
                        {
                            try
                            {
                                UObject? pTgt = null;
                                if (pn.TryGetValue(out FPackageIndex pStateRef, "NotifyStateClass") && !pStateRef.IsNull)
                                    pStateRef.TryLoad(out pTgt);
                                else if (pn.TryGetValue(out FPackageIndex pNotifyRef, "Notify") && !pNotifyRef.IsNull)
                                    pNotifyRef.TryLoad(out pTgt);
                                if (pTgt is null) continue;
                                var pType = pTgt.ExportType;
                                if (!pType.Contains("Niagara", StringComparison.OrdinalIgnoreCase)
                                    && !pType.Contains("Particle", StringComparison.OrdinalIgnoreCase))
                                    continue;

                                float pStart = effectivePropStartOffset + ExtractNotifyStartTime(pn);
                                float pDur = 0f;
                                pn.TryGetValue(out pDur, "Duration");
                                if (pDur <= 0.05f) pDur = 0.85f;

                                string pTmpl = "";
                                foreach (var tProp in new[] { "Template", "PSTemplate", "NiagaraSystem", "SystemTemplate" })
                                {
                                    if (pTgt.TryGetValue(out FPackageIndex tPkg, tProp) && !tPkg.IsNull)
                                    {
                                        pTmpl = tPkg.Name;
                                        break;
                                    }
                                    if (pTgt.TryGetValue(out FSoftObjectPath tSoft, tProp) && !string.IsNullOrWhiteSpace(tSoft.AssetPathName.Text))
                                    {
                                        pTmpl = Path.GetFileNameWithoutExtension(NormalizeAssetObjectPath(tSoft.AssetPathName.Text));
                                        break;
                                    }
                                }

                                Vector3 pLocOff = Vector3.Zero;
                                if (pTgt.TryGetValue(out FVector plv, "LocationOffset"))
                                    pLocOff = (Vector3)Gltf.SwapYZ(plv * UnitScale);

                                string pSock = resolvedBoneName;
                                if (pTgt.TryGetValue(out FName psn, "SocketName") && !string.IsNullOrWhiteSpace(psn.Text)
                                    && psn.Text != "None" && !psn.Text.Equals("root", StringComparison.OrdinalIgnoreCase))
                                {
                                    pSock = $"prop{propIdx}__{psn.Text}";
                                }

                                vfxMeta.Add(new JsonObject
                                {
                                    ["name"] = pTgt.Name,
                                    ["templateName"] = string.IsNullOrWhiteSpace(pTmpl) ? pType : pTmpl,
                                    ["socketName"] = pSock,
                                    ["locationOffset"] = new JsonArray(
                                        MathF.Round(pLocOff.X, 4),
                                        MathF.Round(pLocOff.Y, 4),
                                        MathF.Round(pLocOff.Z, 4)
                                    ),
                                    ["startTime"] = MathF.Round(pStart, 3),
                                    ["duration"] = MathF.Round(pDur, 3),
                                    ["sizeMultiplier"] = 1.0f,
                                    ["spawnCountMultiplier"] = 1.0f,
                                    ["colorA"] = TryReadHexColor(pTgt, "ColorA") ?? TryReadHexColor(pTgt, "Color") ?? TryReadHexColor(pTgt, "PrimaryColor"),
                                    ["colorB"] = TryReadHexColor(pTgt, "ColorB") ?? TryReadHexColor(pTgt, "SecondaryColor"),
                                    ["colorC"] = TryReadHexColor(pTgt, "ColorC")
                                });
                            }
                            catch { }
                        }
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
                            ["hasPropAnim"] = propAnimSeqs is not null && propAnimSeqs.Count > 0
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

        // Mount Toy 3D actor prop (Basketball, Golfball, BeachBall, WaterBalloon, Frisbee, etc.)
        // in the character's right throwing hand if the animation montage didn't spawn a prop itself!
        if (extraToyProps is { Count: > 0 } && propsMeta.Count == 0)
        {
            var meshExportOpts = new ExportOptions(textureFormat: ETextureFormat.Png, exportMaterials: true);
            var meshSession = new ExportSession(meshExportOpts);
            var meshMatFormat = new GltfMaterialFormat(meshExportOpts, meshSession);
            var meshMatCache = new Dictionary<string, MaterialBuilder>(StringComparer.OrdinalIgnoreCase);

            int toyPropIdx = propsMeta.Count;
            string toySocket = boneByName.ContainsKey("weapon_r") ? "weapon_r"
                : boneByName.ContainsKey("hand_r") ? "hand_r"
                : "root";
            var (parentBoneNode, resolvedBoneName, extraLoc, extraRot, extraScale) =
                ResolveSocketToBoneNode(toySocket, boneByName, socketMap, armatureRoot);

            string propNodeName = $"EMOTE_PROP_{toyPropIdx}__{resolvedBoneName}";
            var propMountNode = parentBoneNode
                .CreateNode(propNodeName)
                .WithLocalTranslation(extraLoc)
                .WithLocalRotation(extraRot)
                .WithLocalScale(extraScale);

            int exportedToyMeshes = 0;
            foreach (var tp in extraToyProps)
            {
                try
                {
                    if (tp.SkeletalMesh is not null)
                    {
                        using var pDto = new SkeletalMeshDto(tp.SkeletalMesh, meshExportOpts);
                        if (pDto.LODs.Count == 0) continue;
                        var propPrefix = $"prop{toyPropIdx}__";
                        var propBones = new Dictionary<string, NodeBuilder>(StringComparer.OrdinalIgnoreCase);
                        var propJoints = MergeSkeletonBones(pDto.Bones, propMountNode, propBones, propPrefix);
                        var pMesh = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexJoints4>($"{tp.Name}_Prop{toyPropIdx}");
                        PopulateMeshSections(pMesh, pDto.LODs[0], tp.MaterialOverrides, null, meshExportOpts, meshSession, meshMatFormat, meshMatCache, isSkinned: true);
                        sceneBuilder.AddSkinnedMesh(pMesh, propMountNode.WorldMatrix, propJoints);
                        exportedToyMeshes++;
                    }
                    else if (tp.StaticMesh is not null)
                    {
                        using var pDto = new StaticMeshDto(tp.StaticMesh, meshExportOpts);
                        if (pDto.LODs.Count == 0) continue;
                        var pMesh = new MeshBuilder<VERTEX, VertexColorXTextureX, VertexEmpty>($"{tp.Name}_Prop{toyPropIdx}");
                        PopulateMeshSections(pMesh, pDto.LODs[0], tp.MaterialOverrides, null, meshExportOpts, meshSession, meshMatFormat, meshMatCache, isSkinned: false);
                        sceneBuilder.AddRigidMesh(pMesh, propMountNode);
                        exportedToyMeshes++;
                    }
                }
                catch { }
            }

            if (exportedToyMeshes > 0)
            {
                propsMeta.Add(new JsonObject
                {
                    ["nodeName"] = propNodeName,
                    ["propName"] = extraToyProps[0].Name,
                    ["socketName"] = resolvedBoneName,
                    ["originalSocket"] = toySocket,
                    ["startTime"] = 0f,
                    ["duration"] = MathF.Round(totalDuration, 3),
                    ["hasPropAnim"] = false
                });
            }
        }

        // Embed emote props, VFX, & facial FloatCurves timeline metadata inside glTF scene.extras
        var emoteMetaObj = new JsonObject
        {
            ["version"] = 2,
            ["duration"] = MathF.Round(totalDuration, 3),
            ["props"] = propsMeta,
            ["vfx"] = vfxMeta
        };
        if (faceCurvesJson.Count > 0)
        {
            emoteMetaObj["faceCurveFps"] = 15;
            emoteMetaObj["faceCurves"] = faceCurvesJson;
        }
        sceneBuilder.Extras = new JsonObject
        {
            ["emoteMetadata"] = emoteMetaObj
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

    private static void ApplyPropAnimationsToNodes(
        IReadOnlyList<CAnimSequence> propSeqs,
        IReadOnlyList<MeshBoneDto> propBones,
        NodeBuilder[] propJoints,
        string clipName,
        float startTimeOffset,
        float maxDuration)
    {
        int boneCount = Math.Min(propBones.Count, propJoints.Length);
        var lastRotTime = new float[boneCount];
        var lastPosTime = new float[boneCount];
        var lastScaleTime = new float[boneCount];
        var prevRotQuat = new Quaternion?[boneCount];
        Array.Fill(lastRotTime, -1f);
        Array.Fill(lastPosTime, -1f);
        Array.Fill(lastScaleTime, -1f);

        float cursorTime = 0f;
        foreach (var propSeq in propSeqs)
        {
            var animRef = propSeq.Skeleton.ReferenceSkeleton;
            var animBoneInfos = animRef.FinalRefBoneInfo;
            var animBonePoses = animRef.FinalRefBonePose;

            var animIdxByName = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < animBoneInfos.Length && i < propSeq.Tracks.Count; i++)
            {
                animIdxByName[animBoneInfos[i].Name.Text] = i;
            }

            float fps = propSeq.FramesPerSecond > 1.0f ? propSeq.FramesPerSecond : 30.0f;
            int numFrames = Math.Max(1, propSeq.NumFrames);
            float segStart = propSeq.StartPos > cursorTime + 0.01f ? propSeq.StartPos : cursorTime;
            float availDur = MathF.Max(1f / fps, numFrames / fps);
            float segLen = propSeq.AnimEndTime > 0.01f ? MathF.Min(propSeq.AnimEndTime, availDur) : availDur;
            int step = fps > 45.0f ? 2 : 1;

            for (int b = 0; b < boneCount; b++)
            {
                if (!animIdxByName.TryGetValue(propBones[b].Name, out int trackIdx)) continue;
                var track = propSeq.Tracks[trackIdx];
                if (!track.HasKeys()) continue;

                var node = propJoints[b];
                var basePose = trackIdx < animBonePoses.Length ? animBonePoses[trackIdx] : propBones[b].Transform;
                var rotCurve = track.KeyQuat.Length > 0 ? node.UseRotation(clipName) : null;
                var posCurve = track.KeyPos.Length > 0 ? node.UseTranslation(clipName) : null;
                var scaleCurve = track.KeyScale.Length > 0 ? node.UseScale(clipName) : null;

                for (int f = 0; f < numFrames; f += step)
                {
                    float localSec = f / fps;
                    if (localSec > segLen + 0.001f) break;
                    float clipLocalSec = segStart + localSec;
                    if (maxDuration > 0.05f && clipLocalSec > maxDuration + 0.05f) break;
                    float timeSec = startTimeOffset + clipLocalSec;

                    var q = basePose.Rotation;
                    var p = basePose.Translation;
                    var s = basePose.Scale3D;
                    track.GetBoneTransform(f, numFrames, ref q, ref p, ref s);

                    if (rotCurve is not null && timeSec > lastRotTime[b] + 0.0005f)
                    {
                        var gq = ToGltfQuaternion(q);
                        if (prevRotQuat[b].HasValue && Quaternion.Dot(prevRotQuat[b]!.Value, gq) < 0f)
                            gq = new Quaternion(-gq.X, -gq.Y, -gq.Z, -gq.W);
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
                    if (scaleCurve is not null && timeSec > lastScaleTime[b] + 0.0005f)
                    {
                        var gs = (Vector3)Gltf.SwapYZ(s);
                        if (float.IsFinite(gs.X) && float.IsFinite(gs.Y) && float.IsFinite(gs.Z))
                        {
                            // Clamp negative/zero scale gently to >=0.0001 to prevent singular matrix inversion in Three.js
                            gs = new Vector3(
                                Math.Clamp(MathF.Abs(gs.X), 0.0001f, 20f),
                                Math.Clamp(MathF.Abs(gs.Y), 0.0001f, 20f),
                                Math.Clamp(MathF.Abs(gs.Z), 0.0001f, 20f)
                            );
                            lastScaleTime[b] = timeSec;
                            scaleCurve.SetPoint(timeSec, gs);
                        }
                    }
                }
            }

            cursorTime = segStart + segLen;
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
        bool isCompanionAudio = rootObj.ExportType.Contains("CompanionItemDefinition", StringComparison.OrdinalIgnoreCase);
        int maxExportTracks = isCompanionAudio ? 12 : 8;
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
                if (idx >= maxExportTracks) break;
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
        if (s.Role == "companion_emote") return 0;
        if (s.Role == "companion_voice") return 1;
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
        if (role == "companion_emote")
        {
            return n.Contains("music") ? "Música del gesto" : "Gesto de compañero";
        }
        if (role == "companion_voice")
        {
            if (n.Contains("happy") || n.Contains("joy") || n.Contains("cheer")) return "Voz: Feliz";
            if (n.Contains("excited") || n.Contains("hype") || n.Contains("celebrate")) return "Voz: Emocionado";
            if (n.Contains("laugh") || n.Contains("giggle") || n.Contains("chuckle")) return "Voz: Risa";
            if (n.Contains("curious") || n.Contains("question") || n.Contains("inspect")) return "Voz: Curioso";
            if (n.Contains("interact") || n.Contains("greet") || n.Contains("hello") || n.Contains("pet")) return "Voz: Saludo";
            if (n.Contains("emotereact") || n.Contains("react")) return "Voz: Reacción";
            if (n.Contains("content") || n.Contains("purr") || n.Contains("calm")) return "Voz: Contento";
            if (n.Contains("startled") || n.Contains("surprise") || n.Contains("shock")) return "Voz: Sorprendido";
            if (n.Contains("angry") || n.Contains("mad") || n.Contains("growl")) return "Voz: Enfadado";
            if (n.Contains("worried") || n.Contains("scared") || n.Contains("sad") || n.Contains("whine")) return "Voz: Preocupado";
            if (n.Contains("bored") || n.Contains("yawn") || n.Contains("sleep")) return "Voz: Aburrido";
            if (n.Contains("bark") || n.Contains("woof")) return "Voz: Ladrido";
            if (n.Contains("meow")) return "Voz: Maullido";
            if (n.Contains("roar")) return "Voz: Rugido";
            if (n.Contains("chirp") || n.Contains("tweet")) return "Voz: Trino";
            if (n.Contains("vocal") || n.Contains("_vo_")) return "Voz / Frase";
            return fallbackLabel;
        }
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
        var exportType = rootObj.ExportType;
        int maxResults = exportType.Contains("CompanionItemDefinition", StringComparison.OrdinalIgnoreCase) ? 18 : 12;

        void AddSoundObject(UObject? soundObj, string role, string label, float startTime, bool looping, int depth = 0, int maxToAdd = 99)
        {
            if (soundObj is null || depth > 5 || results.Count >= maxResults || maxToAdd <= 0) return;
            int startCount = results.Count;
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
                        if (results.Count - startCount >= maxToAdd || results.Count >= maxResults) break;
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
                                AddSoundObject(loadedWave, role, label, startTime, looping, depth + 1, maxToAdd - (results.Count - startCount));
                            }
                        }
                    }
                }
            }

            // UMetaSoundSource or any sound/blueprint graph: scan direct properties + package ImportMap!
            if (soundObj.Owner is not null)
            {
                var pkg = soundObj.Owner;
                for (int i = 0; i < pkg.ImportMapLength && results.Count < maxResults && (results.Count - startCount) < maxToAdd; i++)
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
                                AddSoundObject(loaded, role, label, startTime, looping, depth + 1, maxToAdd - (results.Count - startCount));
                            }
                        }
                    }
                    catch { }
                }
            }

            // Also walk all soft/hard sound properties on this object
            if (results.Count - startCount < maxToAdd)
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
            if (props is null || depth > 5 || results.Count >= maxResults) return;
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
            if (depth > 5 || results.Count >= maxResults) return;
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

        // 4. Glider -> OpenSound, OpenFrontEndSound, CloseSound, ThrustLoopSound, ThrustStartSound + DataList + ParachutePrefabClass
        if (exportType.Contains("Glider", StringComparison.OrdinalIgnoreCase))
        {
            foreach (var (prop, role, lbl, loop) in new[]
            {
                ("OpenSound", "open", "Despliegue", false),
                ("OpenFrontEndSound", "open", "Despliegue", false),
                ("OpenSound3P", "open", "Despliegue", false),
                ("ThrustLoopSound", "loop", "Planeo", true),
                ("ThrustLoopSound3P", "loop", "Planeo", true),
                ("ThrustStartSound", "open", "Impulso inicial", false),
                ("CloseSound", "close", "Cierre", false),
                ("CloseSound3P", "close", "Cierre", false)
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
            // Fallback: scan /Sounds/Gliders/<stem>/ when a glider stores audio via DataTable/Cue outside root props
            if (results.Count == 0)
            {
                var gStem = ExtractCosmeticStem(rootObj.Name).ToLowerInvariant();
                if (gStem.Length >= 4)
                {
                    foreach (var k in provider.Files.Keys)
                    {
                        if (results.Count >= 6) break;
                        if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                        var kn = k.Replace('\\', '/').ToLowerInvariant();
                        if (!kn.Contains("/sounds/gliders/") || !kn.Contains(gStem)) continue;
                        try
                        {
                            var pkgPath = k[..^7].Replace('\\', '/');
                            if (provider.TryLoadPackage(pkgPath, out var spkg))
                            {
                                foreach (var se in spkg.GetExports())
                                {
                                    if (se is USoundWave or USoundCue or UMetaUSoundSource)
                                    {
                                        var sn = se.Name.ToLowerInvariant();
                                        var role = sn.Contains("close") ? "close"
                                            : (sn.Contains("loop") || sn.Contains("thrust")) ? "loop"
                                            : "open";
                                        var lbl = role == "close" ? "Cierre"
                                            : role == "loop" ? "Planeo"
                                            : "Despliegue";
                                        AddSoundObject(se, role, lbl, 0f, role == "loop");
                                    }
                                }
                            }
                        }
                        catch { }
                    }
                }
            }
        }

        // 4b. Contrail -> root properties, NiagaraContrailEffect/ContrailEffect sound refs, /Sounds/Contrails/<stem>/,
        // and fallback to Fortnite's genuine skydiving freefall loop so every contrail has real game audio.
        if (exportType.Contains("Contrail", StringComparison.OrdinalIgnoreCase))
        {
            foreach (var (prop, role, lbl, loop) in new[]
            {
                ("OpenSound", "open", "Inicio caída", false),
                ("DeploySound", "open", "Inicio caída", false),
                ("StartSound", "open", "Inicio caída", false),
                ("LoopSound", "loop", "Caída libre", true),
                ("AmbientSound", "loop", "Caída libre", true),
                ("ContrailSound", "loop", "Caída libre", true),
                ("Sound", "loop", "Caída libre", true)
            })
            {
                if (TryLoadReferencedObject<UObject>(rootObj, prop, out var sObj) && sObj is not null)
                    AddSoundObject(sObj, role, lbl, 0f, loop);
            }

            if (results.Count == 0)
            {
                ScanPropertiesForSounds(rootObj.Properties, "loop", "Caída libre", 0f, true, 0);
            }

            // Scan /Sounds/Contrails/ (or /Sounds/ containing contrail/skydive) matching the contrail stem
            if (results.Count == 0)
            {
                var cStem = ExtractCosmeticStem(rootObj.Name).ToLowerInvariant();
                if (cStem.StartsWith("trails_id_", StringComparison.Ordinal) && cStem.Length > 14)
                {
                    // e.g. Trails_ID_019_Rainbow -> rainbow
                    var parts = cStem.Split('_');
                    if (parts.Length >= 4) cStem = string.Join("_", parts[3..]);
                }
                if (cStem.Length >= 3)
                {
                    foreach (var k in provider.Files.Keys)
                    {
                        if (results.Count >= 6) break;
                        if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                        var kn = k.Replace('\\', '/').ToLowerInvariant();
                        if (!(kn.Contains("/sounds/contrails/") || (kn.Contains("/sounds/") && (kn.Contains("contrail") || kn.Contains("skydive")))))
                            continue;
                        if (!kn.Contains(cStem)) continue;
                        try
                        {
                            var pkgPath = k[..^7].Replace('\\', '/');
                            if (provider.TryLoadPackage(pkgPath, out var spkg))
                            {
                                foreach (var se in spkg.GetExports())
                                {
                                    if (se is USoundWave or USoundCue or UMetaUSoundSource)
                                    {
                                        var sn = se.Name.ToLowerInvariant();
                                        bool isLoop = sn.Contains("loop") || sn.Contains("lp") || sn.Contains("freefall") || sn.Contains("ambient");
                                        AddSoundObject(se, isLoop ? "loop" : "open", isLoop ? "Caída libre" : "Efecto estela", 0f, isLoop);
                                    }
                                }
                            }
                        }
                        catch { }
                    }
                }
            }

            // Guaranteed genuine Fortnite freefall contrail audio fallback when a contrail has no custom cue
            if (results.Count == 0)
            {
                foreach (var fallbackPattern in new[]
                {
                    "contrail_freefall_loop",
                    "/sounds/contrails/",
                    "skydive_wind_loop",
                    "freefall_loop"
                })
                {
                    if (results.Count > 0) break;
                    foreach (var k in provider.Files.Keys)
                    {
                        if (results.Count >= 2) break;
                        if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                        var kn = k.Replace('\\', '/').ToLowerInvariant();
                        if (!kn.Contains(fallbackPattern)) continue;
                        try
                        {
                            var pkgPath = k[..^7].Replace('\\', '/');
                            if (provider.TryLoadPackage(pkgPath, out var spkg))
                            {
                                foreach (var se in spkg.GetExports())
                                {
                                    if (se is USoundWave or USoundCue or UMetaUSoundSource)
                                    {
                                        AddSoundObject(se, "loop", "Caída libre (Fortnite)", 0f, true);
                                        if (results.Count >= 2) break;
                                    }
                                }
                            }
                        }
                        catch { }
                    }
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

        // 4d. Spirits / Sprites (ExtractableItemDefinition under SpriteLibrary_*/SpriteDefinitions/)
        if (exportType.Contains("ExtractableItemDefinition", StringComparison.OrdinalIgnoreCase))
        {
            var rawStem = rootObj.Name;
            if (rawStem.StartsWith("ESD_", StringComparison.OrdinalIgnoreCase)) rawStem = rawStem[4..];
            var varIdx = rawStem.IndexOf("_Variant", StringComparison.OrdinalIgnoreCase);
            if (varIdx > 0) rawStem = rawStem[..varIdx];
            var cleanStem = rawStem.Replace("Sprite", "", StringComparison.OrdinalIgnoreCase).Trim('_').ToLowerInvariant();

            // 1) Try Sprite-specific SoundLibrary / Audio folder under SpriteLibrary_*/Content/Assets/Audio/
            if (cleanStem.Length >= 3)
            {
                foreach (var k in provider.Files.Keys)
                {
                    if (results.Count >= 4) break;
                    if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                    var kn = k.Replace('\\', '/').ToLowerInvariant();
                    if (!kn.Contains("/audio/") || !(kn.Contains("spritelibrary_") || kn.Contains("sprites_"))) continue;
                    if (!kn.Contains(cleanStem)) continue;
                    try
                    {
                        var pkgPath = k[..^7].Replace('\\', '/');
                        if (provider.TryLoadPackage(pkgPath, out var spkg))
                        {
                            foreach (var se in spkg.GetExports())
                            {
                                if (se is USoundWave or USoundCue or UMetaUSoundSource)
                                {
                                    AddSoundObject(se, "sfx", "Voz / Efecto de Espíritu", 0f, false);
                                    if (results.Count >= 4) break;
                                }
                            }
                        }
                    }
                    catch { }
                }
            }

            // 2) Fallback: genuine shared Fortnite Sprite audio (Sprite_Air / Sprite_Water / Sprite_Shared)
            if (results.Count == 0)
            {
                foreach (var k in provider.Files.Keys)
                {
                    if (results.Count >= 3) break;
                    if (!k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                    var kn = k.Replace('\\', '/').ToLowerInvariant();
                    if (!(kn.Contains("spriteboons_") || kn.Contains("spritelibrary_") || kn.Contains("sprites_airsprite") || kn.Contains("sprites_watersprite")))
                        continue;
                    if (!kn.Contains("/audio/") && !kn.Contains("/sounds/")) continue;
                    try
                    {
                        var pkgPath = k[..^7].Replace('\\', '/');
                        if (provider.TryLoadPackage(pkgPath, out var spkg))
                        {
                            foreach (var se in spkg.GetExports())
                            {
                                if (se is USoundWave or USoundCue or UMetaUSoundSource)
                                {
                                    AddSoundObject(se, "sfx", "Sonido de Espíritu (Fortnite)", 0f, false);
                                    if (results.Count >= 3) break;
                                }
                            }
                        }
                    }
                    catch { }
                }
            }
        }

        // 4c. Standalone Companions / Sidekicks (CosmeticCompanionItemDefinition)
        // Extracts BOTH:
        //   (a) Companion Emote music/foley ("companion_emote") for synchronized Gesto de compañero playback
        //   (b) Diverse genuine Fortnite Voice Lines / Pet Sounds ("companion_voice"), preferring Spanish L10N
        //       (es -> es-419 -> base non-L10N animal/default VO -> en) and skipping unrelated languages.
        if (exportType.Contains("CompanionItemDefinition", StringComparison.OrdinalIgnoreCase))
        {
            var stem = ExtractCosmeticStem(rootObj.Name);
            var stemLower = stem.ToLowerInvariant();

            static int GetL10nTier(string lowerPath)
            {
                int idx = lowerPath.IndexOf("/l10n/", StringComparison.Ordinal);
                if (idx < 0) return 2; // Base non-L10N (animal vocalizations or default English)
                int start = idx + 6;
                int slash = lowerPath.IndexOf('/', start);
                var lang = slash > start ? lowerPath[start..slash] : lowerPath[start..];
                return lang switch
                {
                    "es" => 0,
                    "es-419" => 1,
                    "en" => 3,
                    _ => 99
                };
            }

            static string VoiceEmotionBucket(string lowerName)
            {
                if (lowerName.Contains("happy") || lowerName.Contains("joy") || lowerName.Contains("cheer")) return "happy";
                if (lowerName.Contains("excited") || lowerName.Contains("hype") || lowerName.Contains("celebrate")) return "excited";
                if (lowerName.Contains("laugh") || lowerName.Contains("giggle") || lowerName.Contains("chuckle")) return "laugh";
                if (lowerName.Contains("interact") || lowerName.Contains("greet") || lowerName.Contains("hello") || lowerName.Contains("pet")) return "interact";
                if (lowerName.Contains("emotereact") || lowerName.Contains("react")) return "react";
                if (lowerName.Contains("curious") || lowerName.Contains("question") || lowerName.Contains("inspect")) return "curious";
                if (lowerName.Contains("content") || lowerName.Contains("purr") || lowerName.Contains("calm")) return "content";
                if (lowerName.Contains("startled") || lowerName.Contains("surprise") || lowerName.Contains("shock")) return "startled";
                if (lowerName.Contains("angry") || lowerName.Contains("mad") || lowerName.Contains("growl")) return "angry";
                if (lowerName.Contains("worried") || lowerName.Contains("scared") || lowerName.Contains("sad") || lowerName.Contains("whine")) return "worried";
                if (lowerName.Contains("bored") || lowerName.Contains("yawn") || lowerName.Contains("sleep")) return "bored";
                if (lowerName.Contains("bark") || lowerName.Contains("woof")) return "bark";
                if (lowerName.Contains("meow")) return "meow";
                return "other";
            }

            var emoteCandidates = new List<(string PkgPath, int Prio)>();
            var voiceWaveCandidates = new List<(string PkgPath, int L10nTier, string Bucket, int Prio)>();
            var voiceLibCandidates = new List<(string PkgPath, int L10nTier, int Prio)>();

            if (!string.IsNullOrWhiteSpace(stem) && stem.Length >= 3)
            {
                foreach (var key in provider.Files.Keys)
                {
                    if (!key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)) continue;
                    var norm = key.Replace('\\', '/');
                    var lower = norm.ToLowerInvariant();
                    if (!lower.Contains("cosmeticcompanions/content/")) continue;
                    if (!lower.Contains("/audio/") && !lower.Contains("/sounds/") && !lower.Contains("/vo/")) continue;

                    var fname = Path.GetFileNameWithoutExtension(lower);
                    bool matchesStem = lower.Contains("/" + stemLower + "/")
                        || fname.Contains("_" + stemLower + "_")
                        || fname.EndsWith("_" + stemLower)
                        || fname.StartsWith(stemLower + "_");
                    if (!matchesStem) continue;

                    int l10n = GetL10nTier(lower);
                    if (l10n >= 99) continue; // Skip unrelated localizations (it, fr, de, ja, etc.)

                    var pkgPath = norm[..^7];

                    // Skip low-level movement foley (footsteps, swim, jump, land, slide, foliage)
                    bool isFoleyNoise = lower.Contains("/footstep") || lower.Contains("/movement/")
                        || lower.Contains("/locomotion/") || lower.Contains("/foliage/")
                        || fname.Contains("footstep") || fname.Contains("_fs_")
                        || fname.Contains("_step_") || fname.Contains("_land_")
                        || fname.Contains("_jump_") || fname.Contains("_swim_");
                    if (isFoleyNoise) continue;

                    bool isEmoteAudio = (lower.Contains("/emote/") || (fname.Contains("emote") && !fname.Contains("emotereact")));
                    if (isEmoteAudio)
                    {
                        if (fname.Contains("playersync")) continue;
                        int ep = fname.Contains("music") ? 0
                            : fname.StartsWith("ip_emote_") || fname.Contains("_emote_01") ? 1
                            : fname.StartsWith("mss_") ? 2
                            : fname.StartsWith("sl_") ? 3
                            : 4;
                        emoteCandidates.Add((pkgPath, ep * 10 + l10n));
                        continue;
                    }

                    bool isVoWave = lower.Contains("/waves/") || fname.StartsWith("ip_vo_") || fname.StartsWith("vo_") || fname.Contains("_vo_");
                    bool isVoContainer = fname.StartsWith("sl_") || fname.StartsWith("mss_") || fname.StartsWith("sc_") || fname.Contains("cue");
                    if (isVoWave && !isVoContainer)
                    {
                        var bucket = VoiceEmotionBucket(fname);
                        int bp = bucket switch
                        {
                            "happy" => 0,
                            "excited" => 1,
                            "interact" => 2,
                            "laugh" => 3,
                            "react" => 4,
                            "curious" => 5,
                            "content" => 6,
                            "bark" or "meow" => 7,
                            "startled" => 8,
                            "angry" => 9,
                            "worried" => 10,
                            "bored" => 11,
                            _ => 12
                        };
                        voiceWaveCandidates.Add((pkgPath, l10n, bucket, bp));
                    }
                    else
                    {
                        int lp = lower.Contains("/vo/") ? 0 : 5;
                        if (fname.StartsWith("sl_")) lp += 1;
                        else if (fname.StartsWith("mss_")) lp += 2;
                        else lp += 3;
                        voiceLibCandidates.Add((pkgPath, l10n, lp));
                    }
                }
            }

            // (a) Add up to 2 Companion Emote sound waves first
            int emoteAdded = 0;
            foreach (var (pkgPath, _) in emoteCandidates.OrderBy(x => x.Prio).Take(6))
            {
                int before = results.Count;
                if (provider.TryLoadPackageObject(pkgPath, out var eObj) && eObj is not null)
                {
                    AddSoundObject(eObj, "companion_emote", "Gesto de compañero", 0f, false, maxToAdd: Math.Max(1, 2 - emoteAdded));
                }
                if (results.Count > before)
                {
                    emoteAdded += results.Count - before;
                    if (emoteAdded >= 2) break;
                }
            }

            // (b) Add up to 9 diverse Voice / Pet Sound waves (1 per emotion bucket first, best L10N tier)
            int voiceAdded = 0;
            if (voiceWaveCandidates.Count > 0)
            {
                int bestTier = voiceWaveCandidates.Min(x => x.L10nTier);
                var tierWaves = voiceWaveCandidates
                    .Where(x => x.L10nTier == bestTier)
                    .OrderBy(x => x.Prio)
                    .ThenBy(x => x.PkgPath, StringComparer.OrdinalIgnoreCase)
                    .ToList();

                // Pass 1: one representative per emotion bucket for rich variety
                var usedBuckets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var overflow = new List<string>();
                foreach (var w in tierWaves)
                {
                    if (voiceAdded >= 9) break;
                    if (w.Bucket != "other" && !usedBuckets.Add(w.Bucket))
                    {
                        overflow.Add(w.PkgPath);
                        continue;
                    }
                    int before = results.Count;
                    if (provider.TryLoadPackageObject(w.PkgPath, out var vObj) && vObj is not null)
                    {
                        AddSoundObject(vObj, "companion_voice", "Voz / Sonido", 0f, false);
                    }
                    if (results.Count > before) voiceAdded += results.Count - before;
                }

                // Pass 2: fill up to 6 voice lines from overflow if pet had few distinct emotion buckets
                foreach (var pkgPath in overflow)
                {
                    if (voiceAdded >= 6) break;
                    int before = results.Count;
                    if (provider.TryLoadPackageObject(pkgPath, out var vObj) && vObj is not null)
                    {
                        AddSoundObject(vObj, "companion_voice", "Voz / Sonido", 0f, false);
                    }
                    if (results.Count > before) voiceAdded += results.Count - before;
                }
            }

            // (c) If direct waves yielded < 3 voices, walk VO SoundLibraries / MetaSounds & rootObj.CosmeticSoundLibraries
            // Cap each single MSS/SL container to 1-2 waves so every emotion category (Happy, Excited, Curious, React, Angry)
            // gets represented instead of one Happy MetaSoundSource filling all slots!
            if (voiceAdded < 3)
            {
                foreach (var (pkgPath, _, _) in voiceLibCandidates.OrderBy(x => x.L10nTier).ThenBy(x => x.Prio).Take(14))
                {
                    if (voiceAdded >= 9 || results.Count >= maxResults) break;
                    int before = results.Count;
                    if (provider.TryLoadPackageObject(pkgPath, out var libObj) && libObj is not null)
                    {
                        var isLib = Path.GetFileNameWithoutExtension(pkgPath).StartsWith("sl_", StringComparison.OrdinalIgnoreCase);
                        AddSoundObject(libObj, "companion_voice", "Voz / Sonido", 0f, false, maxToAdd: isLib ? 6 : 2);
                    }
                    if (results.Count > before) voiceAdded += results.Count - before;
                }
            }

            if (voiceAdded < 2)
            {
                foreach (var libObj in LoadObjectArray(rootObj, "CosmeticSoundLibraries"))
                {
                    if (results.Count >= maxResults) break;
                    var isEmoteLib = libObj.Name.Contains("Emote", StringComparison.OrdinalIgnoreCase);
                    AddSoundObject(
                        libObj,
                        isEmoteLib ? "companion_emote" : "companion_voice",
                        isEmoteLib ? "Gesto de compañero" : "Voz / Sonido",
                        0f,
                        false
                    );
                }
            }

            // (d) Last resort for Emote audio: inspect Sound Notifies on the resolved CompanionEmote montage!
            if (emoteAdded == 0)
            {
                var compEmote = ResolveCompanionEmoteAnimation(provider, rootObj);
                if (compEmote is not null && compEmote.TryGetValue(out FStructFallback[] cNotifies, "Notifies") && cNotifies is not null)
                {
                    foreach (var notify in cNotifies)
                    {
                        if (emoteAdded >= 2 || results.Count >= maxResults) break;
                        UObject? target = null;
                        if (notify.TryGetValue(out FPackageIndex stateRef, "NotifyStateClass") && !stateRef.IsNull)
                            stateRef.TryLoad(out target);
                        else if (notify.TryGetValue(out FPackageIndex notifyRef, "Notify") && !notifyRef.IsNull)
                            notifyRef.TryLoad(out target);
                        if (target is null) continue;
                        var nType = target.ExportType;
                        if (!nType.Contains("Sound", StringComparison.OrdinalIgnoreCase)
                            && !nType.Contains("Audio", StringComparison.OrdinalIgnoreCase)
                            && !nType.Contains("Music", StringComparison.OrdinalIgnoreCase))
                            continue;
                        int before = results.Count;
                        ScanPropertiesForSounds(target.Properties, "companion_emote", "Gesto de compañero", ExtractNotifyStartTime(notify), false, 0);
                        if (results.Count > before) emoteAdded += results.Count - before;
                    }
                }
            }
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
            "MusicPack_", "TOY_", "Toy_", "Shoes_", "Trails_", "CID_", "Companion_"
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
                UMaterialInterface? inspectedMat = obj as UMaterialInterface;
                if (inspectedMat is null && TryLoadReferencedObject<UMaterialInterface>(obj, "ItemWrapMaterial", out var wrapMat) && wrapMat is not null)
                    inspectedMat = wrapMat;
                if (inspectedMat is not null)
                {
                    var texParams = new List<string>();
                    var vecParams = new List<string>();
                    var scalarParams = new List<string>();
                    if (inspectedMat is UMaterialInstanceConstant mic)
                    {
                        var dumpOpts = new ExportOptions(textureFormat: ETextureFormat.Png);
                        foreach (var tp in mic.TextureParameterValues)
                        {
                            texParams.Add($"{tp.Name}={tp.ParameterValue?.Name}");
                            if (!string.IsNullOrWhiteSpace(req.OutputDir) && tp.ParameterValue is not null)
                            {
                                try
                                {
                                    var loadedObj = tp.ParameterValue.Load();
                                    if (loadedObj is UTexture loadedTex)
                                    {
                                        Directory.CreateDirectory(req.OutputDir);
                                        var png = MaterialTextureConverter.Encode(new FMaterialTexture(loadedTex), dumpOpts);
                                        if (png is { Length: > 0 })
                                            File.WriteAllBytes(Path.Combine(req.OutputDir, $"{SanitizeFileName(tp.Name)}_{SanitizeFileName(loadedTex.Name)}.png"), png);
                                    }
                                }
                                catch { }
                            }
                        }
                        foreach (var vp in mic.VectorParameterValues)
                            vecParams.Add($"{vp.Name}=({vp.ParameterValue?.R:F2},{vp.ParameterValue?.G:F2},{vp.ParameterValue?.B:F2},{vp.ParameterValue?.A:F2})");
                        foreach (var sp in mic.ScalarParameterValues)
                            scalarParams.Add($"{sp.Name}={sp.ParameterValue:F2}");
                    }
                    matInfo = new
                    {
                        name = inspectedMat.Name,
                        type = inspectedMat.ExportType,
                        path = inspectedMat.GetPathName(),
                        parent = (inspectedMat as UMaterialInstance)?.Parent?.Name,
                        texParams,
                        vecParams,
                        scalarParams
                    };
                }
                object? extraInfo = null;
                if (obj is USkeletalMesh skMesh)
                {
                    var mats = skMesh.Materials?.Select(m => m?.Name ?? "null").ToList() ?? [];
                    var morphs = skMesh.MorphTargets?.Select(m => m?.Name ?? "null").Take(50).ToList() ?? [];
                    var boneNames = skMesh.ReferenceSkeleton?.FinalRefBoneInfo?.Select(b => b.Name.Text).ToList() ?? [];
                    extraInfo = new
                    {
                        materials = mats,
                        morphTargetCount = skMesh.MorphTargets?.Length ?? 0,
                        morphs,
                        boneCount = boneNames.Count,
                        bones = boneNames.Take(120).ToList()
                    };
                }
                else if (obj is CUE4Parse.UE4.Objects.Engine.Animation.UPoseAsset poseAsset)
                {
                    var poseNames = poseAsset.PoseContainer?.GetPoseNames().ToList() ?? [];
                    var tracks = poseAsset.PoseContainer?.Tracks?.Select(t => t.Text).ToList() ?? [];
                    var curves = poseAsset.PoseContainer?.Curves?.Select(c => c.CurveName.Text).ToList() ?? [];
                    var sampleKeys = new List<string>();
                    if (CUE4Parse_Conversion.PoseAsset.PoseAssetConverter.TryConvert(poseAsset, out var conv))
                    {
                        foreach (var p in conv.Poses.Where(p => p.PoseName.Contains("blink", StringComparison.OrdinalIgnoreCase) || p.PoseName.Contains("jaw_open", StringComparison.OrdinalIgnoreCase)).Take(2))
                        {
                            var ks = p.Keys.Where(k => k.Location.Size() > 0.01f || MathF.Abs(k.Rotation.W) < 0.9999f)
                                .Take(6)
                                .Select(k => $"{k.BoneName}:pos=({k.Location.X:F2},{k.Location.Y:F2},{k.Location.Z:F2}),rot=({k.Rotation.X:F3},{k.Rotation.Y:F3},{k.Rotation.Z:F3},{k.Rotation.W:F3})");
                            sampleKeys.Add($"{p.PoseName}=>[{string.Join("; ", ks)}]");
                        }
                    }
                    extraInfo = new
                    {
                        bAdditivePose = poseAsset.bAdditivePose,
                        basePoseIndex = poseAsset.BasePoseIndex,
                        poseCount = poseNames.Count,
                        poseNames = poseNames.Take(80).ToList(),
                        trackCount = tracks.Count,
                        tracks = tracks.Take(80).ToList(),
                        curveCount = curves.Count,
                        curves = curves.Take(40).ToList(),
                        sampleKeys
                    };
                }
                else if (obj is UAnimSequence animSeq)
                {
                    var floatCurves = animSeq.CompressedCurveData?.FloatCurves?
                        .Select(fc =>
                        {
                            var keys = fc.FloatCurve?.Keys ?? [];
                            float minV = keys.Length > 0 ? keys.Min(k => k.Value) : 0f;
                            float maxV = keys.Length > 0 ? keys.Max(k => k.Value) : 0f;
                            return $"{fc.CurveName.Text}[{keys.Length}k:{minV:F2}..{maxV:F2}]";
                        })
                        .ToList() ?? [];
                    var seqNotifies = animSeq.TryGetValue(out FStructFallback[] sn, "Notifies") && sn is not null ? sn : Array.Empty<FStructFallback>();
                    var notifies = seqNotifies.Select(n =>
                    {
                        float st = ExtractNotifyStartTime(n);
                        float dur = 0f;
                        n.TryGetValue(out dur, "Duration");
                        UObject? tgt = null;
                        if (n.TryGetValue(out FPackageIndex sr, "NotifyStateClass") && !sr.IsNull) sr.TryLoad(out tgt);
                        else if (n.TryGetValue(out FPackageIndex nr, "Notify") && !nr.IsNull) nr.TryLoad(out tgt);
                        var tProps = tgt?.Properties.Select(p => $"{p.Name.Text}={p.Tag?.GenericValue}").ToList() ?? [];
                        return new { start = st, dur, target = tgt?.ExportType, targetName = tgt?.Name, tProps };
                    }).ToList();
                    var movingBones = new List<string>();
                    try
                    {
                        var (aSet, _) = ConvertAnimsResilient(animSeq);
                        var cSeq = aSet.Sequences.FirstOrDefault();
                        if (cSeq is not null && aSet.Skeleton?.ReferenceSkeleton is { } rs)
                        {
                            int bc = Math.Min(rs.FinalRefBoneInfo.Length, cSeq.Tracks.Count);
                            for (int bi = 0; bi < bc; bi++)
                            {
                                var tr = cSeq.Tracks[bi];
                                if (!tr.HasKeys()) continue;
                                var bn = rs.FinalRefBoneInfo[bi].Name.Text;
                                var bp = rs.FinalRefBonePose[bi];
                                float maxRotDeg = 0f, maxPosCm = 0f;
                                var q0 = bp.Rotation; var p0 = bp.Translation; var s0 = bp.Scale3D;
                                tr.GetBoneTransform(0, Math.Max(1, cSeq.NumFrames), ref q0, ref p0, ref s0);
                                int stepF = Math.Max(1, cSeq.NumFrames / 12);
                                for (int fi = 0; fi < cSeq.NumFrames; fi += stepF)
                                {
                                    var q = bp.Rotation; var p = bp.Translation; var s = bp.Scale3D;
                                    tr.GetBoneTransform(fi, Math.Max(1, cSeq.NumFrames), ref q, ref p, ref s);
                                    float dot = MathF.Abs(q.X * q0.X + q.Y * q0.Y + q.Z * q0.Z + q.W * q0.W);
                                    float deg = 2f * MathF.Acos(Math.Clamp(dot, 0f, 1f)) * 180f / MathF.PI;
                                    if (deg > maxRotDeg) maxRotDeg = deg;
                                    float dx = p.X - p0.X, dy = p.Y - p0.Y, dz = p.Z - p0.Z;
                                    float dist = MathF.Sqrt(dx * dx + dy * dy + dz * dz);
                                    if (dist > maxPosCm) maxPosCm = dist;
                                }
                                // Also check deviation from rest pose at frame 0
                                float dotR = MathF.Abs(q0.X * bp.Rotation.X + q0.Y * bp.Rotation.Y + q0.Z * bp.Rotation.Z + q0.W * bp.Rotation.W);
                                float degR = 2f * MathF.Acos(Math.Clamp(dotR, 0f, 1f)) * 180f / MathF.PI;
                                float distR = MathF.Sqrt((p0.X - bp.Translation.X) * (p0.X - bp.Translation.X) + (p0.Y - bp.Translation.Y) * (p0.Y - bp.Translation.Y) + (p0.Z - bp.Translation.Z) * (p0.Z - bp.Translation.Z));
                                if (maxRotDeg > 1.5f || maxPosCm > 0.15f || degR > 5f || distR > 0.5f)
                                    movingBones.Add($"{bn}(r:{maxRotDeg:F1}d/p:{maxPosCm:F2}cm/r0:{degR:F0}d/p0:{distR:F1}cm)");
                            }
                        }
                    }
                    catch { }
                    extraInfo = new
                    {
                        numFrames = animSeq.NumFrames,
                        length = animSeq.SequenceLength,
                        additive = animSeq.AdditiveAnimType.ToString(),
                        compressedCurveCount = animSeq.CompressedCurveNames?.Length ?? 0,
                        curveCodecPath = animSeq.CurveCodecPath,
                        floatCurveCount = floatCurves.Count,
                        floatCurves = floatCurves.Take(100).ToList(),
                        pupilSamples = animSeq.CompressedCurveData?.FloatCurves?
                            .Where(fc => fc.CurveName.Text.Contains("pupil", StringComparison.OrdinalIgnoreCase))
                            .SelectMany(fc => (fc.FloatCurve?.Keys ?? []).Where((_, idx) => idx % 8 == 0).Select(k => $"{k.Time:F2}s={k.Value:F3}"))
                            .ToList(),
                        movingBoneCount = movingBones.Count,
                        movingBones = movingBones.Take(120).ToList(),
                        notifies
                    };
                }
                else if (obj is UAnimMontage mont)
                {
                    var segs = mont.SlotAnimTracks.SelectMany(st => st.AnimTrack.AnimSegments.Select(s =>
                        $"{st.SlotName.Text}: start={s.StartPos:F3} end={s.AnimEndTime:F3} loop={s.LoopingCount} anim={s.AnimReference?.Name}")).ToList();
                    var montNotifies = mont.TryGetValue(out FStructFallback[] mn, "Notifies") && mn is not null ? mn : Array.Empty<FStructFallback>();
                    var notifies = montNotifies.Select(n =>
                    {
                        float st = ExtractNotifyStartTime(n);
                        float dur = 0f;
                        n.TryGetValue(out dur, "Duration");
                        UObject? tgt = null;
                        if (n.TryGetValue(out FPackageIndex sr, "NotifyStateClass") && !sr.IsNull) sr.TryLoad(out tgt);
                        else if (n.TryGetValue(out FPackageIndex nr, "Notify") && !nr.IsNull) nr.TryLoad(out tgt);
                        var tProps = tgt?.Properties.Select(p => $"{p.Name.Text}={p.Tag?.GenericValue}").ToList() ?? [];
                        return new { start = st, dur, target = tgt?.ExportType, targetName = tgt?.Name, tProps };
                    }).ToList();
                    extraInfo = new { length = mont.CalculateSequenceLength(), segments = segs, notifies };
                }
                assetInfo = new
                {
                    name = obj.Name,
                    type = obj.ExportType,
                    props,
                    material = matInfo,
                    extra = extraInfo,
                    vfsSources = provider.MountedVfs
                        .Where(v => v.Files.Keys.Any(k => k.EndsWith($"{obj.Name}.uasset", StringComparison.OrdinalIgnoreCase)))
                        .Select(v => v.Name)
                        .ToList(),
                    winningVfs = provider.Files.TryGetValue(
                        provider.Files.Keys.FirstOrDefault(k => k.EndsWith($"{obj.Name}.uasset", StringComparison.OrdinalIgnoreCase)) ?? "",
                        out var wf) ? (wf as CUE4Parse.UE4.VirtualFileSystem.VfsEntry)?.Vfs.Name : null
                };
            }
        }

        WriteJson(new { ok = true, asset = assetInfo, matches });
        return 0;
    }

    private static int HandleAuditCompanions(BridgeRequest req)
    {
        using var provider = OpenProvider(req, loadMappings: true, enableOnDemand: true);
        provider.LoadVirtualPaths();

        var companionFiles = provider.Files.Keys
            .Where(k => k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase))
            .Where(k =>
            {
                var n = k.Replace('\\', '/');
                var fn = Path.GetFileNameWithoutExtension(n);
                return (n.Contains("CosmeticCompanions/", StringComparison.OrdinalIgnoreCase)
                        && fn.StartsWith("Companion_", StringComparison.OrdinalIgnoreCase))
                    || fn.StartsWith("PetCarrier_", StringComparison.OrdinalIgnoreCase);
            })
            .OrderBy(k => k, StringComparer.OrdinalIgnoreCase)
            .ToList();

        var meshExportOpts = new ExportOptions(
            meshFormat: EMeshFormat.Gltf2,
            meshQuality: EMeshQuality.Highest,
            textureFormat: ETextureFormat.Png,
            exportMaterials: true,
            exportMorphTargets: false
        );
        var exportSession = new ExportSession(meshExportOpts);
        var materialFormat = new GltfMaterialFormat(meshExportOpts, exportSession);

        var issues = new List<object>();
        var allEyeMats = new List<object>();
        var allSections = new List<object>();
        int totalCompanions = 0;
        int totalMeshes = 0;
        int totalSections = 0;

        static string GetParentChain(UMaterialInterface? start)
        {
            var names = new List<string>();
            var cur = start;
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int d = 0; d < 7 && cur is not null; d++)
            {
                if (!seen.Add(cur.GetPathName())) break;
                names.Add(cur.Name);
                if (cur is UMaterialInstance mi && mi.Parent is not null && !mi.Parent.IsNull)
                {
                    try { mi.Parent.TryLoad<UMaterialInterface>(out cur); } catch { cur = null; }
                }
                else break;
            }
            return string.Join(" -> ", names);
        }

        static (bool IsUniformWhiteOrFlat, float AvgLum, float Spread, float BoxAvgLum, float BoxSpread) InspectImageUniformity(
            ImageBuilder? img, float u0, float v0, float u1, float v1)
        {
            if (img is null || img.Content.IsEmpty) return (true, 1f, 0f, 1f, 0f);
            try
            {
                using var pic = SixLabors.ImageSharp.Image.Load<SixLabors.ImageSharp.PixelFormats.Rgba32>(img.Content.Content.Span);
                int stepX = Math.Max(1, pic.Width / 24);
                int stepY = Math.Max(1, pic.Height / 24);
                float minLum = 1f, maxLum = 0f, sumLum = 0f;
                int cnt = 0;
                for (int y = 0; y < pic.Height; y += stepY)
                {
                    for (int x = 0; x < pic.Width; x += stepX)
                    {
                        var p = pic[x, y];
                        float l = (0.299f * p.R + 0.587f * p.G + 0.114f * p.B) / 255f;
                        if (l < minLum) minLum = l;
                        if (l > maxLum) maxLum = l;
                        sumLum += l;
                        cnt++;
                    }
                }
                float avg = cnt > 0 ? sumLum / cnt : 1f;
                float spread = maxLum - minLum;

                // Also inspect specifically inside the section's UV0 bounding box!
                int bx0 = Math.Clamp((int)MathF.Floor(u0 * pic.Width), 0, pic.Width - 1);
                int bx1 = Math.Clamp((int)MathF.Ceiling(u1 * pic.Width), 0, pic.Width - 1);
                int by0 = Math.Clamp((int)MathF.Floor(v0 * pic.Height), 0, pic.Height - 1);
                int by1 = Math.Clamp((int)MathF.Ceiling(v1 * pic.Height), 0, pic.Height - 1);
                float bMin = 1f, bMax = 0f, bSum = 0f;
                int bCnt = 0;
                int bStepX = Math.Max(1, (bx1 - bx0) / 20);
                int bStepY = Math.Max(1, (by1 - by0) / 20);
                for (int y = by0; y <= by1; y += bStepY)
                {
                    for (int x = bx0; x <= bx1; x += bStepX)
                    {
                        var p = pic[x, y];
                        float l = (0.299f * p.R + 0.587f * p.G + 0.114f * p.B) / 255f;
                        if (l < bMin) bMin = l;
                        if (l > bMax) bMax = l;
                        bSum += l;
                        bCnt++;
                    }
                }
                float bAvg = bCnt > 0 ? bSum / bCnt : avg;
                float bSpread = bCnt > 0 ? (bMax - bMin) : spread;

                return ((spread < 0.04f && avg > 0.88f) || (bSpread < 0.05f && bAvg > 0.86f), avg, spread, bAvg, bSpread);
            }
            catch
            {
                return (false, 0.5f, 0.5f, 0.5f, 0.5f);
            }
        }

        void AuditMeshLod<TVertex>(
            string cid,
            string meshName,
            MeshLodDto<TVertex> lod,
            Dictionary<int, UMaterialInterface> overrides,
            VariantApplicationState variantState,
            Dictionary<string, MaterialBuilder> matCache,
            bool isSkinned) where TVertex : struct, IMeshVertex
        {
            for (int si = 0; si < lod.Sections.Length; si++)
            {
                var section = lod.Sections[si];
                var slot = lod.Owner.GetMaterial(section);
                overrides.TryGetValue(section.MaterialIndex, out var overrideMat);

                UMaterialInterface? rawMat = overrideMat;
                if (rawMat is null && slot?.Material is { } sr && !sr.IsNull)
                {
                    try { sr.TryLoad<UMaterialInterface>(out rawMat); } catch { }
                }
                if (rawMat is not null)
                {
                    var sw = variantState.TrySwapMaterial(rawMat);
                    if (sw is not null) rawMat = sw;
                }
                if (IsHiddenCullMaterial(rawMat)) continue;
                totalSections++;

                var mb = BuildPbrMaterial(overrideMat, slot, $"Slot_{si}", variantState, meshExportOpts, exportSession, materialFormat, matCache);
                if (isSkinned && lod.ExtraUvs.Length > 0 && rawMat is not null)
                    TryBakeFlipbookFaceOntoMaterial(rawMat, mb, lod, section, meshExportOpts);
                if (isSkinned && rawMat is not null)
                    TryBakeCompanionEyeMaterial(rawMat, mb, lod, section, meshExportOpts, null);

                var baseCh = mb.GetChannel(KnownChannel.BaseColor);
                var baseImg = baseCh?.Texture?.PrimaryImage;
                bool hasBaseTex = baseImg is not null && !baseImg.Content.IsEmpty;
                Vector4 baseCol = Vector4.One;
                if (baseCh is not null && baseCh.Parameters.TryGetValue(KnownProperty.RGBA, out var rgbaObj))
                {
                    baseCol = (Vector4)rgbaObj;
                }
                var matName = rawMat?.Name ?? mb.Name;
                var lower = matName.ToLowerInvariant();
                var parentChain = GetParentChain(rawMat);
                var parentLower = parentChain.ToLowerInvariant();
                bool isEye = lower.Contains("eye") || lower.Contains("iris") || lower.Contains("pupil")
                    || lower.Contains("cornea") || parentLower.Contains("eye");
                bool isTransparentIntentional = mb.AlphaMode == SharpGLTF.Materials.AlphaMode.BLEND && baseCol.W < 0.35f;

                float u0 = float.MaxValue, u1 = float.MinValue, v0 = float.MaxValue, v1 = float.MinValue;
                float eu0 = float.MaxValue, eu1 = float.MinValue, ev0 = float.MaxValue, ev1 = float.MinValue;
                for (int f = 0; f < section.NumFaces; f++)
                {
                    for (int k = 0; k < 3; k++)
                    {
                        var vIdx = lod.Indices[section.FirstIndex + f * 3 + k];
                        var uv = (Vector2)lod.Vertices[vIdx].Uv;
                        if (uv.X < u0) u0 = uv.X; if (uv.X > u1) u1 = uv.X;
                        if (uv.Y < v0) v0 = uv.Y; if (uv.Y > v1) v1 = uv.Y;
                        if (lod.ExtraUvs.Length > 0)
                        {
                            var euv = (Vector2)lod.ExtraUvs[0][vIdx];
                            if (euv.X < eu0) eu0 = euv.X; if (euv.X > eu1) eu1 = euv.X;
                            if (euv.Y < ev0) ev0 = euv.Y; if (euv.Y > ev1) ev1 = euv.Y;
                        }
                    }
                }

                bool isFlatWhiteTex;
                float avgLum;
                float spread;
                float boxAvgLum;
                float boxSpread;
                if (hasBaseTex)
                {
                    (isFlatWhiteTex, avgLum, spread, boxAvgLum, boxSpread) = InspectImageUniformity(baseImg, u0, v0, u1, v1);
                }
                else
                {
                    isFlatWhiteTex = true;
                    avgLum = (baseCol.X + baseCol.Y + baseCol.Z) / 3f;
                    spread = 0f;
                    boxAvgLum = avgLum;
                    boxSpread = 0f;
                }

                bool isFlatWhiteColor = !hasBaseTex && !isTransparentIntentional
                    && baseCol.X > 0.90f && baseCol.Y > 0.90f && baseCol.Z > 0.90f;

                var hTex = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
                var hVec = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
                var hScal = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
                if (rawMat is UMaterialInstanceConstant)
                    CollectMaterialInstanceChainParams(rawMat, hTex, hVec, hScal);

                bool hasSpecialTexOrParam = hTex.Keys.Any(k =>
                    k.Contains("eye", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("pupil", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("iris", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("flipbook", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("fb_", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("brow", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("mouth", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("face", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("dfl", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("visor", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("fx2", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("custom color", StringComparison.OrdinalIgnoreCase)
                    || k.Contains("pattern", StringComparison.OrdinalIgnoreCase))
                    || parentLower.Contains("flipbook")
                    || parentLower.Contains("anime")
                    || parentLower.Contains("toon")
                    || parentLower.Contains("slurp")
                    || parentLower.Contains("whisker");

                bool flagged = (!hasBaseTex && !isTransparentIntentional)
                    || (hasBaseTex && isFlatWhiteTex && !isTransparentIntentional)
                    || (isEye && !isTransparentIntentional && (!hasBaseTex || boxSpread < 0.10f));

                var entry = new
                {
                    cid,
                    mesh = meshName,
                    mat = matName,
                    parents = parentChain,
                    isEye,
                    hasSpecialTexOrParam,
                    flagged,
                    hasBaseTex,
                    baseImg = baseImg?.Name,
                    isFlatWhiteTex,
                    isFlatWhiteColor,
                    avgLum = MathF.Round(avgLum, 2),
                    spread = MathF.Round(spread, 2),
                    boxAvgLum = MathF.Round(boxAvgLum, 2),
                    boxSpread = MathF.Round(boxSpread, 2),
                    rgba = new[] { MathF.Round(baseCol.X, 2), MathF.Round(baseCol.Y, 2), MathF.Round(baseCol.Z, 2), MathF.Round(baseCol.W, 2) },
                    alpha = mb.AlphaMode.ToString(),
                    extraUvs = lod.ExtraUvs.Length,
                    hasVCol = lod.VertexColors is { Length: > 0 },
                    uvBox = new[] { MathF.Round(u0, 3), MathF.Round(v0, 3), MathF.Round(u1, 3), MathF.Round(v1, 3) },
                    uv1Box = lod.ExtraUvs.Length > 0 ? new[] { MathF.Round(eu0, 3), MathF.Round(ev0, 3), MathF.Round(eu1, 3), MathF.Round(ev1, 3) } : null,
                    texParams = hTex.Select(kv => $"{kv.Key}={kv.Value.Name}").ToList(),
                    vecParams = hVec.Select(kv => $"{kv.Key}=({kv.Value.R:F2},{kv.Value.G:F2},{kv.Value.B:F2})").Take(24).ToList(),
                    scalParams = hScal.Select(kv => $"{kv.Key}={kv.Value:F2}").Take(32).ToList()
                };

                allSections.Add(entry);
                if (isEye) allEyeMats.Add(entry);
                if (flagged) issues.Add(entry);
            }
        }

        var filterIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (!string.IsNullOrWhiteSpace(req.AssetPath))
        {
            foreach (var tok in req.AssetPath.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                filterIds.Add(tok);
        }
        string? dumpDir = string.IsNullOrWhiteSpace(req.OutputDir) ? null : req.OutputDir;
        if (dumpDir is not null) Directory.CreateDirectory(dumpDir);

        foreach (var fileKey in companionFiles)
        {
            var pkgPath = fileKey[..^7].Replace('\\', '/');
            var cid = Path.GetFileName(pkgPath);
            if (cid.Contains("Test", StringComparison.OrdinalIgnoreCase)
                || cid.Contains("Placeholder", StringComparison.OrdinalIgnoreCase)
                || cid.Contains("Default", StringComparison.OrdinalIgnoreCase))
                continue;
            if (filterIds.Count > 0 && !filterIds.Contains(cid))
                continue;

            var rootObj = LoadRequestedObject(provider, pkgPath);
            if (rootObj is null) continue;

            var variantState = new VariantApplicationState();
            var parts = CollectCosmeticMeshParts(rootObj, null, variantState);
            if (parts.Count == 0) continue;
            totalCompanions++;

            var matCache = new Dictionary<string, MaterialBuilder>(StringComparer.OrdinalIgnoreCase);

            foreach (var part in parts)
            {
                if (part.SkeletalMesh is not null)
                {
                    try
                    {
                        using var dto = new SkeletalMeshDto(part.SkeletalMesh, meshExportOpts);
                        if (dto.LODs.Count == 0) continue;
                        totalMeshes++;
                        AuditMeshLod(cid, part.SkeletalMesh.Name, dto.LODs[0], part.MaterialOverrides, variantState, matCache, isSkinned: true);
                        if (dumpDir is not null)
                        {
                            foreach (var mbItem in matCache.Values)
                            {
                                var bImg = mbItem.GetChannel(KnownChannel.BaseColor)?.Texture?.PrimaryImage;
                                if (bImg is null || bImg.Content.IsEmpty) continue;
                                var bName = bImg.Name ?? mbItem.Name;
                                if (bName.EndsWith("_BakedFace", StringComparison.Ordinal)
                                    || bName.EndsWith("_BakedEye", StringComparison.Ordinal)
                                    || bName.EndsWith("_BakedSlurp", StringComparison.Ordinal))
                                {
                                    try
                                    {
                                        using var pic = SixLabors.ImageSharp.Image.Load<Rgba32>(bImg.Content.Content.Span);
                                        if (pic.Width > 512 || pic.Height > 512)
                                            pic.Mutate(x => x.Resize(new ResizeOptions { Mode = ResizeMode.Max, Size = new Size(512, 512) }));
                                        pic.SaveAsPng(Path.Combine(dumpDir, $"{SanitizeFileName(cid)}__{SanitizeFileName(bName)}.png"));
                                    }
                                    catch { }
                                }
                            }
                        }
                    }
                    catch { }
                }
                else if (part.StaticMesh is not null)
                {
                    try
                    {
                        using var dto = new StaticMeshDto(part.StaticMesh, meshExportOpts);
                        if (dto.LODs.Count == 0) continue;
                        totalMeshes++;
                        AuditMeshLod(cid, part.StaticMesh.Name, dto.LODs[0], part.MaterialOverrides, variantState, matCache, isSkinned: false);
                    }
                    catch { }
                }
            }
        }

        WriteJson(new
        {
            ok = true,
            totalCompanions,
            totalMeshes,
            totalSections,
            issueCount = issues.Count,
            eyeMatCount = allEyeMats.Count,
            issues,
            allEyeMats,
            allSections
        });
        return 0;
    }

    private static void DumpCompanionSectionDetails<TVertex>(
        string cid,
        MeshLodDto<TVertex> lod,
        Dictionary<int, UMaterialInterface> overrides,
        VariantApplicationState variantState,
        ExportOptions opts,
        string dumpRoot) where TVertex : struct, IMeshVertex
    {
        var cDir = Path.Combine(dumpRoot, cid);
        Directory.CreateDirectory(cDir);
        var sectionInfos = new List<object>();

        for (int si = 0; si < lod.Sections.Length; si++)
        {
            var section = lod.Sections[si];
            var slot = lod.Owner.GetMaterial(section);
            overrides.TryGetValue(section.MaterialIndex, out var rawMat);
            if (rawMat is null && slot?.Material is { } sr && !sr.IsNull)
            {
                try { sr.TryLoad<UMaterialInterface>(out rawMat); } catch { }
            }
            if (rawMat is not null)
            {
                var sw = variantState.TrySwapMaterial(rawMat);
                if (sw is not null) rawMat = sw;
            }
            if (rawMat is null || IsHiddenCullMaterial(rawMat)) continue;

            var hTex = new Dictionary<string, UTexture>(StringComparer.OrdinalIgnoreCase);
            var hVec = new Dictionary<string, FLinearColor>(StringComparer.OrdinalIgnoreCase);
            var hScal = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);
            if (rawMat is UMaterialInstanceConstant)
                CollectMaterialInstanceChainParams(rawMat, hTex, hVec, hScal);

            // Inspect UV1 tiles & VertexColor buckets per triangle!
            var uv1Tiles = new Dictionary<string, int>();
            var uv1TileUv0Boxes = new Dictionary<string, float[]>();
            var vcolBuckets = new Dictionary<string, int>();
            FColor[]? colors = lod.VertexColors is { Length: > 0 } ? lod.VertexColors[0].Colors : null;
            var extraUv1 = lod.ExtraUvs.Length > 0 ? lod.ExtraUvs[0] : null;

            for (int f = 0; f < section.NumFaces; f++)
            {
                int i0 = (int)lod.Indices[section.FirstIndex + f * 3 + 0];
                int i1 = (int)lod.Indices[section.FirstIndex + f * 3 + 1];
                int i2 = (int)lod.Indices[section.FirstIndex + f * 3 + 2];

                var u0a = (Vector2)lod.Vertices[i0].Uv;
                var u0b = (Vector2)lod.Vertices[i1].Uv;
                var u0c = (Vector2)lod.Vertices[i2].Uv;
                float u0Min = MathF.Min(u0a.X, MathF.Min(u0b.X, u0c.X));
                float u0Max = MathF.Max(u0a.X, MathF.Max(u0b.X, u0c.X));
                float v0Min = MathF.Min(u0a.Y, MathF.Min(u0b.Y, u0c.Y));
                float v0Max = MathF.Max(u0a.Y, MathF.Max(u0b.Y, u0c.Y));

                if (extraUv1 is not null)
                {
                    var e0 = (Vector2)extraUv1[i0];
                    var e1 = (Vector2)extraUv1[i1];
                    var e2 = (Vector2)extraUv1[i2];
                    float avgU = (e0.X + e1.X + e2.X) / 3f;
                    float avgV = (e0.Y + e1.Y + e2.Y) / 3f;
                    string tileKey = (MathF.Abs(avgU) < 0.002f && MathF.Abs(avgV) < 0.002f)
                        ? "zero"
                        : $"u{(int)MathF.Floor(avgU)}_v{(int)MathF.Floor(avgV)}";
                    uv1Tiles[tileKey] = uv1Tiles.GetValueOrDefault(tileKey) + 1;
                    if (!uv1TileUv0Boxes.TryGetValue(tileKey, out var box))
                    {
                        uv1TileUv0Boxes[tileKey] = new[] { u0Min, v0Min, u0Max, v0Max };
                    }
                    else
                    {
                        if (u0Min < box[0]) box[0] = u0Min;
                        if (v0Min < box[1]) box[1] = v0Min;
                        if (u0Max > box[2]) box[2] = u0Max;
                        if (v0Max > box[3]) box[3] = v0Max;
                    }
                }

                if (colors is not null)
                {
                    float r = MathF.Round((colors[i0].R + colors[i1].R + colors[i2].R) / (3f * 255f) * 20f) / 20f;
                    float g = MathF.Round((colors[i0].G + colors[i1].G + colors[i2].G) / (3f * 255f) * 20f) / 20f;
                    float b = MathF.Round((colors[i0].B + colors[i1].B + colors[i2].B) / (3f * 255f) * 20f) / 20f;
                    string ck = $"{r:F2},{g:F2},{b:F2}";
                    vcolBuckets[ck] = vcolBuckets.GetValueOrDefault(ck) + 1;
                }
            }

            // Dump key textures (resized <= 512px)
            var savedTex = new List<string>();
            foreach (var (pk, tex) in hTex)
            {
                var pkl = pk.ToLowerInvariant();
                if (pkl.Contains("normal") || pkl.Contains("srm") || pkl.Contains("rough")
                    || pkl.Contains("fuzz") || pkl.Contains("aniso") || pkl.Contains("thinfilm")
                    || pkl.Contains("lut") || pkl.Contains("noise") || pkl.Contains("gradient"))
                    continue;
                if (pkl.Contains("diffuse") || pkl.Contains("color_lit") || pkl.Contains("eye")
                    || pkl.Contains("pupil") || pkl.Contains("flipbook") || pkl.Contains("fb_")
                    || pkl.Contains("brow") || pkl.Contains("mouth") || pkl.Contains("mask")
                    || pkl.Contains("fx") || pkl.Contains("emissive") || pkl.Contains("visor")
                    || pkl.Contains("dfl_map"))
                {
                    try
                    {
                        var bytes = MaterialTextureConverter.Encode(new FMaterialTexture(tex), opts);
                        if (bytes is { Length: > 0 })
                        {
                            using var img = SixLabors.ImageSharp.Image.Load<Rgba32>(bytes);
                            string dims = $"{img.Width}x{img.Height}";
                            if (img.Width > 512 || img.Height > 512)
                            {
                                img.Mutate(x => x.Resize(new ResizeOptions { Mode = ResizeMode.Max, Size = new Size(512, 512) }));
                            }
                            var fname = $"{SanitizeFileName(rawMat.Name)}__{SanitizeFileName(pk)}__{SanitizeFileName(tex.Name)}.png";
                            img.SaveAsPng(Path.Combine(cDir, fname));
                            savedTex.Add($"{pk}={tex.Name} ({dims}) -> {fname}");
                        }
                    }
                    catch { }
                }
            }

            sectionInfos.Add(new
            {
                sectionIndex = si,
                mat = rawMat.Name,
                numFaces = section.NumFaces,
                uv1Tiles,
                uv1TileUv0Boxes = uv1TileUv0Boxes.ToDictionary(kv => kv.Key, kv => kv.Value.Select(v => MathF.Round(v, 3)).ToArray()),
                topVCols = vcolBuckets.OrderByDescending(kv => kv.Value).Take(12).ToDictionary(kv => kv.Key, kv => kv.Value),
                savedTex,
                allVecs = hVec.ToDictionary(kv => kv.Key, kv => new[] { MathF.Round(kv.Value.R, 3), MathF.Round(kv.Value.G, 3), MathF.Round(kv.Value.B, 3), MathF.Round(kv.Value.A, 3) }),
                allScalars = hScal.ToDictionary(kv => kv.Key, kv => MathF.Round(kv.Value, 3))
            });
        }

        File.WriteAllText(Path.Combine(cDir, "details.json"), JsonSerializer.Serialize(sectionInfos, new JsonSerializerOptions { WriteIndented = true }));
    }

    public static string NormalizeAssetObjectPath(string raw)
    {
        var trimmed = raw.Trim();
        var dotIdx = trimmed.IndexOf('.');
        return dotIdx > 0 ? trimmed[..dotIdx] : trimmed;
    }

    private static bool IsBlockedEmoteAnimBoneName(string boneName)
    {
        // Facial bones are now preserved so Three.js retargeting can drive genuine facial
        // expressions via safe world-aligned delta retargeting without shredding stylized skins!
        // Only filter non-character camera / IK / physics helper bones.
        if (string.IsNullOrWhiteSpace(boneName)) return false;
        var lower = boneName.Trim().ToLowerInvariant();
        return lower.StartsWith("ik_")
            || lower.StartsWith("camera")
            || lower.StartsWith("vb_")
            || lower.StartsWith("dyn_");
    }

    private static string SanitizeFileName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var chars = name.Select(c => invalid.Contains(c) ? '_' : c).ToArray();
        return new string(chars).Trim('_');
    }
}
